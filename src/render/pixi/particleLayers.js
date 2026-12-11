/**
 * The particles of a scene, for one renderer worker: a batch for every layer that has them (gpuParticleBatch.js), the
 * custom layers' and the entities' own. A custom layer asks for its batch and draws it at its place or through its look
 * (customLayers.js). The entities' particles draw in the entities' root: among the sprites where those sort by y
 * (sortedParticles.js), and over them where they do not.
 */
import { GpuParticles } from '../../core/gpuParticles.js';
import { Layer } from '../../core/layer.js';
import { Time } from '../../core/timeScale.js';
import { GpuParticleLayerBatch } from '../gpuParticleBatch.js';
import { RingTextures } from '../gpuRingArray.js';
import { cameraViewBox } from '../viewBox.js';

/** Screen px round the view in which particles are drawn too. */
const VIEW_MARGIN = 32;

export class PixiParticleLayers {
  /** @param {object} worker the PixiRenderer that owns this (its renderer, camera, assets and entities' root) */
  constructor(worker) {
    this.worker = worker;
    /** @type {GpuParticleLayerBatch[]} */
    this.batches = [];
    /** The entities' particles as the sorted ones are kept (SortedLayer's `cl`): a custom layer's runtime, what it reads. */
    this.entities = null;
    /** How many particles the last frame drew. */
    this.drawn = 0;
    this._clock = new Float64Array(1);
    this._view = new Float32Array(4);
    /** WebGL's, for as long as the renderer lives. */
    this._textures = null;
  }

  /**
   * A layer's batch, drawn from now on (update).
   * @param {object} info GpuParticles.layerOf(...)
   * @param {{ blend: string, look?: boolean, pixelSnap?: boolean, label: string }} draws how it draws: a layer with a
   *   `look` draws with the blend of its picture
   */
  makeBatch(info, { blend, look = false, pixelSnap = false, label }) {
    const { worker } = this;
    const { assets } = worker;
    if (!assets.gpuAnimStartSource) assets.rebuildGpuAnimStartLookup();
    if (!worker._useWebGpu && this._textures === null) this._textures = new RingTextures(worker.pixiApp.renderer);
    const batch = new GpuParticleLayerBatch({
      info,
      sorted: worker.sortedParticles.takes(info, blend),
      textures: this._textures,
      shaders: worker._engineShaders,
      atlasSource: assets.resolveAtlasSource(),
      lutSource: assets.texLutSource,
      animStartSource: assets.gpuAnimStartSource,
      blendMode: blend,
      additive: !look && blend === 'add',
      pixelSnap,
      look,
      label,
    });
    batch.container.blendMode = blend;
    this.batches.push(batch);
    return batch;
  }

  /** The entities' own particles (particle.maxParticles), once their root is made. */
  initEntities() {
    const info = GpuParticles.layerOf(Layer.entitiesId);
    if (!info) return;
    const gpu = this.makeBatch(info, { blend: 'normal', label: 'entities-particles' });
    this.entities = { gpu, layerId: info.id, layerName: info.name };
    if (!gpu.sorted) this.worker._entitiesRoot.addChild(gpu.container);
  }

  /** The atlas, its lookup or the animations' table was made again. */
  setTextures(atlasSource) {
    const { texLutSource, gpuAnimStartSource } = this.worker.assets;
    for (const batch of this.batches) batch.setTextures(atlasSource, texLutSource, gpuAnimStartSource);
  }

  /** Every frame: the particles emitted since the last one up, and what each ring draws in this view. */
  update() {
    const { batches, worker } = this;
    this.drawn = 0;
    if (batches.length === 0) return;
    Time.readSimNowInto(this._clock, 0);
    const zoom = worker._renderZoom || 1;
    const view = this._view;
    cameraViewBox(view, worker._renderCameraX, worker._renderCameraY, worker.canvasWidth / zoom, worker.canvasHeight / zoom, worker._renderCameraRot || 0);
    // A particle's call ends and stands where its numbers say within a frame of them; a few screen px are wider still.
    const margin = VIEW_MARGIN / Math.min(1, zoom);
    view[0] -= margin;
    view[1] -= margin;
    view[2] += margin;
    view[3] += margin;
    for (let i = 0; i < batches.length; i++) {
      batches[i].update(this._clock, view);
      this.drawn += batches[i].drawnParticles;
    }
  }

  /**
   * WebGPU: the pipelines of the draws that go to `canvas`, built while the scene loads, so the first emit of a game waits
   * for none (WebGL links its programs ahead as they are made: pixiWorker _linkProgramsAhead).
   * @param {(mesh: object, shader: object, geometry: object, surface: object, blendMode: string) => void} ahead
   * @param {object} canvas
   */
  buildPipelinesAhead(ahead, canvas) {
    for (const batch of this.batches) {
      if (batch.look) continue;
      for (const mesh of batch.rings[0].meshes) ahead(mesh, mesh.shader, mesh.geometry, canvas, mesh.state.blendMode);
    }
  }

  /** Before the layers are made again. */
  destroyAll() {
    for (const batch of this.batches) batch.destroy();
    this.batches = [];
    this.entities = null;
    this.drawn = 0;
  }
}
