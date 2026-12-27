/**
 * DX-LATHE: the lathe casters' passes of one renderer worker (latheShadowMap.js's programs), after the cards' and the
 * columns' in the sun's map and in the lamps' floor half. Of the keyed caster rows the caster batch committed, the ones
 * whose record says LATHE go into this pass's own instances (compactLatheRows), as the keyed columns' do
 * (shadowMaps.js _keyedColumnsHost); the unit lathe (latheMesh) is their vertices. Nothing runs while no record is a
 * lathe's (CasterWayTable.lathes). Everything is made on first use but the programs, which the worker makes at start
 * (program, N-739); the buffers, meshes and shaders are the worker's renderer's for as long as it lives, and the profiles'
 * texture (assets.latheSource) is re-pointed when the atlas makes a new one (pointLathePrograms).
 */

import { Buffer, BufferUsage, Container, Geometry, GlProgram, GpuProgram, Mesh } from '../../vendor/pixi.min.js';
import { GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS } from '../gpuQueueLayout.js';
import {
  LATHE_LAMP_FRAGMENT, LATHE_SUN_FRAGMENT, compactLatheRows, latheLampVertex, latheLampWgsl, latheMesh, latheSunVertex,
  latheSunWgsl,
} from '../latheShadowMap.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../spriteIndexed.js';
import { glProgramFrom } from '../webgl/glProgram.js';
import { sunShadowGpuProgram } from '../webgpu/instancedSpriteWgsl.js';
import { mapDepthState } from './shadowMaps.js';
import { mapTexelIds } from '../sunShadowMap.js';

/** The lathe casters' passes for one renderer worker. */
export class PixiLatheCasters {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, backend, shaders, batches and maps) */
  constructor(worker) {
    this.worker = worker;
    // The unit lathe's vertices and indices (static buffers), made with the first pass.
    this._vertices = null;
    this._indices = null;
    // The sun's pass and the lamps' (_passFor): program, rows and two ring slots of instances.
    this._sun = null;
    this._lamp = null;
  }

  /**
   * This frame's lathes for `light` (0 the sun's map, 1 the lamps' floor half) as a container to render after the light's
   * cards and columns, or null with no lathe row: the committed caster rows (`rows` of them in the caster batch's
   * rowsData) whose record says LATHE for the light, as two ring slots' instances.
   * @param {number} light
   * @param {number} rows
   */
  host(light, rows) {
    const entities = this.worker.entitiesBatch;
    const ways = entities ? entities.casterWays : null;
    const casters = this.worker.gpuCasterBatch;
    if (rows <= 0 || ways === null || ways.lathes <= 0 || !casters) return null;
    const pass = this._passFor(light, casters);
    if (pass === null) return null;
    const F = pass.floats;
    let n = compactLatheRows(casters.rowsData, rows, F, ways.records, light, pass.rows);
    if (n > pass.rows.length / F) {
      let cap = Math.max(64, pass.rows.length / F);
      while (cap < n) cap *= 2;
      pass.rows = new Float32Array(cap * F);
      for (const slot of pass.slots) slot.dispose();
      pass.slots = [];
      n = compactLatheRows(casters.rowsData, rows, F, ways.records, light, pass.rows);
    }
    if (n <= 0) return null;
    if (pass.slots.length === 0) {
      for (let k = 0; k < 2; k++) pass.slots.push(this._slot(pass, k));
    }
    const slot = pass.slots[pass.ring];
    pass.ring ^= 1;
    slot.rowBuffer.update(n * F * 4);
    slot.mesh.geometry.instanceCount = n;
    return slot.host;
  }

  /** The lamps' program, which binds the tiles' texture (lampMap.js _pointTilePrograms); null before the first lathe. */
  get lampShader() {
    return this._lamp !== null ? this._lamp.shader : null;
  }

  /** The profiles' texture for every lathe program, after the atlas made a new one (assets.js _buildLatheTexture). */
  pointLathePrograms() {
    const source = this.worker.assets.latheSourceOrEmpty();
    const passes = [this._sun, this._lamp];
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p !== null && p.shader.resources.uLathe !== source) p.shader.resources.uLathe = source;
    }
  }

  /**
   * A light's program (0 the sun's map, 1 the lamps') over the keyed caster rows, or null when its sources did not load.
   * N-739: the worker also makes it at start (_makeFirstUsePrograms), as sunMapKeyedProgram, wherever that light has its map:
   * any caster may turn lathe in play (setLathe), and nothing says so before its record comes. Made with its pass, it linked
   * in that frame, 170 ms of a first visit.
   * @param {number} light
   * @returns {object|null} what PIXI.Shader takes: { glProgram } or { gpuProgram }
   */
  program(light) {
    const shaders = this.worker._engineShaders;
    const lamp = light !== 0;
    const name = lamp ? 'lamp-map-lathes' : 'sun-map-lathes';
    if (this.worker._useWebGpu) {
      if (!shaders?.shadowWgsl) return null;
      const keyed = spriteIndexedWgsl(shaders.shadowWgsl, { shadow: true, casterRows: true, light: lamp });
      const source = lamp ? latheLampWgsl(keyed) : latheSunWgsl(keyed);
      const options = { statics: true, lampTiles: lamp, lathe: true };
      return { gpuProgram: sunShadowGpuProgram(GpuProgram, mapTexelIds(source), lamp ? 'mainFragLamp' : 'mainFragMap', name, options) };
    }
    if (!shaders?.shadowVert) return null;
    const keyed = spriteIndexedVertex(shaders.shadowVert, { shadow: true, casterRows: true, light: lamp });
    const vertex = lamp ? latheLampVertex(keyed) : latheSunVertex(keyed);
    return { glProgram: glProgramFrom(GlProgram, vertex, mapTexelIds(lamp ? LATHE_LAMP_FRAGMENT : LATHE_SUN_FRAGMENT), name) };
  }

  /**
   * A light's pass, made on first use: its program over the keyed rows (the cards' head, the statics, records and
   * animation by key: makeKeyedRowsShader), the map's uniforms, the caster batch's keyed geometry as its rows' layout.
   * Null where the entity batch keeps no keyed frames or the map's passes are not made yet.
   */
  _passFor(light, casters) {
    const key = light === 0 ? '_sun' : '_lamp';
    if (this[key] !== null) return this[key];
    const worker = this.worker;
    const entities = worker.entitiesBatch;
    const lamp = light !== 0;
    const uniforms = lamp ? worker.lampMap.uniforms : worker.shadowMaps.sunMapUniforms;
    if (!entities || !entities.keyed || !uniforms || (lamp && !worker.lampMap.tileSource)) return null;
    const program = this.program(light);
    if (program === null) return null;
    const r = casters.resources;
    const shader = entities.makeKeyedRowsShader(program, {
      uTexture: r.uTexture,
      uSampler: r.uSampler,
      uTexLut: r.uTexLut,
      uLathe: worker.assets.latheSourceOrEmpty(),
      ...(lamp ? { uLampTiles: worker.lampMap.tileSource } : {}),
      uniforms,
    });
    if (shader === null) return null;
    if (this._vertices === null) {
      const mesh = latheMesh();
      this._vertices = new Buffer({ data: mesh.vertices, usage: BufferUsage.VERTEX, label: 'lathe-vertices' });
      this._indices = new Buffer({ data: mesh.indices, usage: BufferUsage.INDEX, label: 'lathe-indices' });
    }
    const floats = lamp ? GPU_KEYED_STAMP_FLOATS : GPU_KEYED_CASTER_FLOATS;
    this[key] = {
      shader,
      state: mapDepthState(),
      rows: new Float32Array(64 * floats),
      slots: [],
      ring: 0,
      label: lamp ? 'lamp-map-lathes' : 'sun-map-lathes',
      floats,
      layout: casters.geometry(lamp),
    };
    return this[key];
  }

  /**
   * One ring slot of a pass: a buffer over the pass's rows (the keyed rows' layout, an instance a row) and the mesh over
   * it and the unit lathe. STATIC on WebGL, as the columns' slots (shadowMaps.js _columnsSlot says why).
   */
  _slot(pass, k) {
    const usage = BufferUsage.VERTEX | BufferUsage.COPY_DST | (this.worker._useWebGpu ? 0 : BufferUsage.STATIC);
    const rowBuffer = new Buffer({ data: pass.rows, usage, label: `${pass.label}-rows-${k}` });
    const attributes = { aLatheVertex: { buffer: this._vertices, format: 'float32x3', stride: 12, offset: 0 } };
    for (const [name, a] of Object.entries(pass.layout.attributes)) {
      if (name === 'aQuad') continue;
      attributes[name] = { buffer: rowBuffer, format: a.format, stride: a.stride, offset: a.offset, instance: true };
    }
    const geometry = new Geometry({ attributes, indexBuffer: this._indices });
    const mesh = new Mesh({ geometry, shader: pass.shader, state: pass.state, label: pass.label });
    // A depth test keeps the highest point (the nearest the lamp) with its caster; a mesh's blend mode holds only as a child.
    mesh.blendMode = 'none';
    const host = new Container();
    host.addChild(mesh);
    return {
      rowBuffer,
      mesh,
      host,
      dispose() {
        host.destroy({ children: true });
        geometry.destroy();
        rowBuffer.destroy();
      },
    };
  }
}
