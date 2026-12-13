// A WebGPU program's explicit layout names its resources by group and binding, and Pixi files a Shader's resources by
// the WGSL's own declarations (extractStructAndGroups): a name the layout lists that the WGSL does not declare goes to a
// spare group, and the bind group then lacks that binding. Pixi reports it as "the resource bound as '<name>' was
// destroyed while a shader still uses it" on every frame (the lamps' map columns' uFoot did, DX-SHADOW3D F7). Every
// program the engine builds from transformed WGSL declares what its layout names, at the same group and binding.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SUN_MAP_COLUMNS, sunMapColumnsWgsl, sunMapWgsl } from '../../src/render/sunShadowMap.js';
import { lampMapColumnsWgsl, lampMapWgsl } from '../../src/render/lampShadowMap.js';
import { volumeLampWgsl, volumeMapGpuProgram, volumeMapWgsl } from '../../src/render/volumeShadowMap.js';
import { pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import {
  instancedSpriteGpuProgram,
  instancedSpriteIndexedGpuProgram,
  sunShadowGpuProgram,
} from '../../src/render/webgpu/instancedSpriteWgsl.js';
import { readEngineShader } from './engineShaderSources.mjs';

const shader = readEngineShader;
const GpuProgram = { from: (o) => o };

/** The WGSL's declared bindings as Pixi reads them: `@group(g) @binding(b) var<…> name`. */
function declared(wgsl) {
  const out = new Map();
  for (const m of wgsl.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<[^>]+>)?\s+(\w+)/g)) {
    out.set(m[3], `${m[1]}:${m[2]}`);
  }
  return out;
}

/**
 * The names the vertex entry reads, through the functions it calls (E-467: pixel depth's vertex asks the twin page's level
 * count, and a layout that showed uMaps to the fragment alone made the pipeline invalid).
 */
function vertexReads(wgsl, entry) {
  const bodies = new Map();
  for (const m of wgsl.matchAll(/fn (\w+)\([^]*?\{\n([^]*?)\n\}\n/g)) bodies.set(m[1], m[2]);
  const seen = new Set([entry]);
  const names = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    for (const id of (bodies.get(queue.pop()) || '').match(/\b\w+\b/g) || []) {
      names.add(id);
      if (bodies.has(id) && !seen.has(id)) { seen.add(id); queue.push(id); }
    }
  }
  return names;
}

function assertLayoutDeclared(label, program) {
  // Pixi's ProgramLayout is an array: 8.23's encoder sets the groups from 0 to layout.length (an object set none).
  assert.ok(Array.isArray(program.layout), `${label}: the layout is an array`);
  const source = program.vertex.source;
  const have = declared(source);
  for (const [group, names] of Object.entries(program.layout)) {
    for (const [name, binding] of Object.entries(names)) {
      assert.equal(have.get(name), `${group}:${binding}`, `${label}: the layout's ${name} (group ${group}, binding ${binding})`);
    }
  }
  // And the GPU layout has an entry at each of those bindings.
  // And the GPU layout has an entry at each of those bindings, visible to the vertex stage where the vertex reads it.
  const inVertex = vertexReads(source, program.vertex.entryPoint);
  for (const [name, binding] of Object.entries(program.layout[2] || {})) {
    const entry = program.gpuLayout[2].find((e) => e.binding === binding);
    assert.ok(entry, `${label}: gpuLayout has ${name}'s binding ${binding}`);
    if (inVertex.has(name)) assert.ok((entry.visibility & 1) !== 0, `${label}: ${name} is visible to the vertex, which reads it`);
  }
}

test('the sun and lamps\' shadow programs declare every binding their layouts name', () => {
  const wgsl = shader('instancedSpriteShadow.wgsl');
  const cases = [
    ['sun-map', sunMapWgsl(wgsl), 'mainFragMap', {}],
    ['sun-map-columns', sunMapColumnsWgsl(wgsl, SUN_MAP_COLUMNS), 'mainFragMap', { maps: true }],
    ['lamp-map', lampMapWgsl(wgsl), 'mainFragLamp', { lampTiles: true }],
    ['lamp-map-columns', lampMapColumnsWgsl(wgsl), 'mainFragLamp', { maps: true, lampTiles: true }],
  ];
  for (const [name, source, frag, opts] of cases) {
    assertLayoutDeclared(name, sunShadowGpuProgram(GpuProgram, source, frag, name, opts));
  }
});

test('the volumes\' map programs declare every binding their layouts name', () => {
  const mesh = shader('meshUvFill.wgsl');
  assertLayoutDeclared('sun-map-volumes', volumeMapGpuProgram(GpuProgram, volumeMapWgsl(mesh), 'mainFragMap', 'v'));
  assertLayoutDeclared(
    'lamp-map-volumes',
    volumeMapGpuProgram(GpuProgram, volumeLampWgsl(mesh), 'mainFragLamp', 'l', { lampTiles: true }),
  );
});

test('the sprites\' pixel depth programs declare every binding their layouts name', () => {
  const sprite = shader('instancedSprite.wgsl');
  // DX-FACEDEPTH: the opaque pass's two programs and the edge pass's, with faces.
  for (const cull of ['none', 'flat', 'heights']) {
    assertLayoutDeclared(`sprite-depth faces ${cull}`, instancedSpriteGpuProgram(GpuProgram, pixelDepthWgsl(sprite, { faces: true, cull }), 'mainFrag', 'f', { maps: true }));
  }
  assertLayoutDeclared('sprite-depth', instancedSpriteGpuProgram(GpuProgram, pixelDepthWgsl(sprite), 'mainFrag', 's', { maps: true }));
  const indexed = spriteIndexedWgsl(sprite);
  assertLayoutDeclared('sprite-indexed-depth', instancedSpriteIndexedGpuProgram(GpuProgram, pixelDepthWgsl(indexed), 'mainFrag', 'i', { maps: true }));
});

test('the G-buffer passes and the light pass declare every binding their layouts name', async () => {
  const { faceMapWgsl, lightingSource } = await import('../../src/render/faceMap.js');
  const { lightingGpuProgram } = await import('../../src/render/webgpu/pixiMeshWgsl.js');
  const sprite = shader('instancedSprite.wgsl');
  for (const [gbuf, unshaded, unshadedMask] of [[false, false, false], [true, false, false], [true, true, false], [true, true, true]]) {
    const opts = { gbuf, unshaded, unshadedMask };
    const entries = unshadedMask ? ['mainFragUnshadedMask'] : gbuf ? ['mainFragFace', 'mainFragGbuf', 'mainFragUnshaded'] : ['mainFragFace'];
    for (const entry of entries) {
      const label = `${entry} gbuf=${gbuf} unshaded=${unshaded} unshadedMask=${unshadedMask}`;
      assertLayoutDeclared(`face ${label}`, instancedSpriteGpuProgram(GpuProgram, faceMapWgsl(sprite, opts), entry, 'f', { maps: true }));
      assertLayoutDeclared(
        `face indexed ${label}`,
        instancedSpriteIndexedGpuProgram(GpuProgram, spriteIndexedWgsl(faceMapWgsl(sprite, opts)), entry, 'f', { maps: true }),
      );
    }
  }
  const { unshadedCompositeGpuProgram } = await import('../../src/render/unshadedComposite.js');
  const layer = unshadedCompositeGpuProgram(GpuProgram);
  assertLayoutDeclared('unshaded layer', layer);
  const lighting = shader('lightingBasic.wgsl');
  const { lightTilesGpuProgram } = await import('../../src/render/lightTiles.js');
  for (const faces of [false, true]) {
    for (const sunMap of [false, true]) {
      for (const lampMap of [false, true]) {
        for (const ids of [false, true]) {
          // E-205: the light tiles' texture at binding 8.
          const source = lightingSource(lighting, { faces, sunMap, selfShadow: true, lampMap, ids });
          assertLayoutDeclared(
            `lighting faces=${faces} sunMap=${sunMap} lampMap=${lampMap} ids=${ids}`,
            lightTilesGpuProgram(GpuProgram, (G) => lightingGpuProgram(G, source, 'l', faces, sunMap, lampMap, ids)),
          );
        }
      }
    }
  }
});

test('the pixel depth programs with words, and their edge entries, declare every binding their layouts name', async () => {
  const { gbufAttributeWgsl } = await import('../../src/render/faceMap.js');
  const sprite = gbufAttributeWgsl(shader('instancedSprite.wgsl'));
  for (const entry of ['mainFrag', 'mainFragEdge']) {
    assertLayoutDeclared(`sprite-depth-gbuf ${entry}`, instancedSpriteGpuProgram(GpuProgram, pixelDepthWgsl(sprite, { gbuf: true }), entry, 's', { maps: true }));
    assertLayoutDeclared(
      `sprite-indexed-depth-gbuf ${entry}`,
      instancedSpriteIndexedGpuProgram(GpuProgram, pixelDepthWgsl(spriteIndexedWgsl(sprite), { poseAlpha: true, gbuf: true }), entry, 'i', { maps: true }),
    );
  }
});

test('Pixi\'s encoder sets every group an engine program\'s layout lists', async () => {
  const { GpuEncoderSystem } = await import('../../node_modules/pixi.js/lib/rendering/renderers/gpu/GpuEncoderSystem.mjs');
  const { lightingGpuProgram } = await import('../../src/render/webgpu/pixiMeshWgsl.js');
  const { lightTilesGpuProgram } = await import('../../src/render/lightTiles.js');
  const { lightEdgesGpuProgram } = await import('../../src/render/lightEdges.js');
  const programs = [
    ['sun-map', sunShadowGpuProgram(GpuProgram, sunMapWgsl(shader('instancedSpriteShadow.wgsl')), 'mainFragMap', 'sun-map', {})],
    ['lighting with tiles', lightTilesGpuProgram(GpuProgram, (G) => lightingGpuProgram(G, shader('lightingBasic.wgsl'), 'l'))],
    ['light edges', lightEdgesGpuProgram(GpuProgram, 'unshadedFloor')],
  ];
  for (const [label, gpuProgram] of programs) {
    const set = [];
    const encoder = Object.create(GpuEncoderSystem.prototype);
    encoder.setBindGroup = (index) => set.push(index);
    encoder._setShaderBindGroups({ gpuProgram, groups: { 0: {}, 1: {}, 2: {} } }, true);
    assert.deepEqual(set, [0, 1, 2], label);
  }
});
