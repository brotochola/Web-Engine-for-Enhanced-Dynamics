/**
 * The particles of a scene, for one renderer worker: a batch for every layer that has them (gpuParticleBatch.js), the
 * custom layers' and the entities' own. A custom layer asks for its batch and draws it at its place or through its look
 * (customLayers.js). The entities' particles draw in the entities' root: among the sprites where those sort by y
 * (sortedParticles.js), and over them where they do not. Where the particles light the scene (lighting.particleLights), the
 * light pass draws their lights too (drawLights).
 */
import { GpuParticles } from '../../core/gpuParticles.js';
import { Layer } from '../../core/layer.js';
import { Time } from '../../core/timeScale.js';
import { GpuParticleLayerBatch } from '../gpuParticleBatch.js';
import { GpuParticleEnds } from '../gpuParticleEnds.js';
import { GPU_PARTICLE_PASS } from '../gpuParticleDepth.js';
import { HaloPass } from '../haloPass.js';
import { RingTextures } from '../gpuRingArray.js';
import { Container, Matrix } from '../../vendor/pixi.min.js';
import { cameraViewBox } from '../viewBox.js';
import { layerIsVisible } from './layerHelpers.js';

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
    /** @type {HaloPass|null} N-640: the entities' halos after their particles, where those do not sort among them. */
    this._halos = null;
    /** How many particles the last frame drew. */
    this.drawn = 0;
    this._clock = new Float64Array(1);
    /** Whether update() has read the clock: _clock is then the last frame's (a batch made again starts from it). */
    this._framed = false;
    this._view = new Float32Array(4);
    /** WebGL's, for as long as the renderer lives. */
    this._textures = null;
    /** @type {GpuParticleEnds|null} DX-GPUBULLETS: the bullets' ends, which every batch binds; made with the first. */
    this.ends = null;
    /** The batches' lights, and how they are drawn into the light's target. */
    this._lights = new Container();
    this._lightView = { resolution: 1 };
    this._lightOptions = { container: this._lights, target: null, clear: false, transform: new Matrix() };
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
    if (this.ends === null) this.ends = new GpuParticleEnds(GpuParticles.bulletEnds, this._textures);
    const sorted = worker.sortedParticles.takes(info, blend);
    const batch = new GpuParticleLayerBatch({
      info,
      sorted,
      // DX-GPUBULLETS: the particles that stand under the light (the entities' own, a sorted layer's) may be unshaded.
      unshaded: worker.lightingEnabled === true && (sorted || info.id === Layer.entitiesId),
      textures: this._textures,
      shaders: worker._engineShaders,
      atlasSource: assets.resolveAtlasSource(),
      lutSource: assets.texLutSource,
      animStartSource: assets.gpuAnimStartSource,
      ends: this.ends,
      blendMode: blend,
      additive: !look && blend === 'add',
      pixelSnap,
      look,
      lightsScaleY: GpuParticles.lights ? worker._groundScaleY : null,
      // DX-GPUDECALS: a particle that stays on the floor is drawn until it is stamped (gpuParticleLandings.js).
      decals: worker.decalsEnabled === true,
      // Its first frame's window from the last frame's clock, where the layers are made again (no landing stamped twice).
      lastFrameMs: this._framed ? this._clock[0] : -Infinity,
      label,
    });
    batch.container.blendMode = blend;
    if (batch.light !== null) this._lights.addChild(batch.light.container);
    this.batches.push(batch);
    return batch;
  }

  /** The entities' own particles (particle.maxParticlesPerThread), once their root is made. */
  initEntities() {
    const info = GpuParticles.layerOf(Layer.entitiesId);
    if (!info) return;
    const gpu = this.makeBatch(info, { blend: 'normal', label: 'entities-particles' });
    this.entities = { gpu, layerId: info.id, layerName: info.name };
    if (gpu.sorted) return;
    this.worker._entitiesRoot.addChild(gpu.container);
    // N-640: the entities' halos over their particles (haloPass.js), right after them.
    const host = new Container();
    host.label = 'entities-particles-halos';
    this.worker._entitiesRoot.addChild(host);
    this._halos = new HaloPass(this.worker.entitiesBatch, null, host, false);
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
    if (this.ends !== null) this.ends.update();
    // N-684: at the clock of the queue frame drawn (pre-render's particle clock: the logic frames whose poses it drew), so a
    // particle emitted by a later logic frame, at its entity's later place, is not born yet beside the sprite drawn where
    // the entity was. Read live it drew a follower's newest dot a frame ahead of its sprite in most frames since the
    // simulation of the next frame runs while this one is drawn (E-661). NaN (no logic frame out, no logic worker): live.
    const queued = worker._queueParticleClock;
    if (queued === queued) this._clock[0] = queued;
    else Time.readSimNowInto(this._clock, 0);
    this._framed = true;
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
    const entities = this.entities;
    if (this._halos !== null) {
      this._halos.update(entities.gpu.drawnParticles > 0 && layerIsVisible(entities.layerId) && !worker._lightGlowAdd
        && worker.lighting.glowsInView > 0);
    }
  }

  /**
   * DX-GPUBULLETS: the unshaded particles' draws this frame, into `host` (emptied first): those of the layers that may have
   * one alive and show. N-670: the lighting draws them on the canvas after the light, and those layers' other draws leave
   * them out (GpuParticleLayerBatch.setUnshadedAfterLight); with `on` false (the light not drawn) none, and every layer
   * draws its own lit. Returns how many layers draw there.
   * @param {Container} host
   * @param {boolean} on
   */
  unshadedDraws(host, on) {
    let n = 0;
    const now = this._clock[0];
    for (let i = 0; i < this.batches.length; i++) {
      const batch = this.batches[i];
      if (batch.unshaded === null) continue;
      const after = on && batch.unshadedLive(now) && layerIsVisible(batch.info.id);
      batch.setUnshadedAfterLight(after);
      if (!after) continue;
      const container = batch.unshaded.container;
      container.alpha = Layer._alpha ? Layer._alpha[batch.info.id] : 1;
      if (host.children[n] !== container) host.addChildAt(container, n);
      n++;
    }
    while (host.children.length > n) host.removeChildAt(n);
    return n;
  }

  /**
   * The particles' lights, added to what the light pass left in its target (gpuParticleLights.js).
   * @param {object} target the light's
   * @param {number} resolution its px a canvas px
   */
  drawLights(target, resolution) {
    let shows = false;
    for (let i = 0; i < this.batches.length; i++) {
      const { light, info, rings } = this.batches[i];
      let lit = false;
      for (let r = 0; r < rings.length; r++) lit = lit || rings[r].light.visible;
      light.container.visible = lit && layerIsVisible(info.id);
      light.container.alpha = Layer._alpha ? Layer._alpha[info.id] : 1;
      shows = shows || light.container.visible;
    }
    if (!shows) return;
    const options = this._lightOptions;
    this._lightView.resolution = resolution;
    this.worker._writeCameraRtTransform(options.transform, this._lightView);
    options.target = target;
    this.worker._submitRender(options);
  }

  /**
   * WebGPU: the pipelines of the draws that go to `canvas` and of the lights', built while the scene loads, so the first
   * emit of a game waits for none (WebGL links its programs ahead as they are made: pixiWorker _linkProgramsAhead).
   * @param {(mesh: object, shader: object, geometry: object, surface: object, blendMode: string) => void} ahead
   * @param {object} canvas
   * @param {object} lightTarget
   */
  buildPipelinesAhead(ahead, canvas, lightTarget) {
    for (const { look, passes, rings: [{ meshes, light }] } of this.batches) {
      for (let p = 0; p < meshes.length; p++) {
        const mesh = meshes[p];
        // A look layer's go into its picture, but its lights and its unshaded particles (N-670: on the canvas, after the light).
        if (look && mesh !== light && passes[p].kind !== GPU_PARTICLE_PASS.UNSHADED) continue;
        ahead(mesh, mesh.shader, mesh.geometry, mesh === light ? lightTarget : canvas, mesh.state.blendMode);
      }
    }
  }

  /** Before the layers are made again. */
  destroyAll() {
    for (const batch of this.batches) batch.destroy();
    this.batches = [];
    this.entities = null;
    if (this.ends !== null) {
      this.ends.destroy();
      this.ends = null;
    }
    if (this._halos !== null) {
      const host = this._halos.host;
      this._halos.destroy();
      this._halos = null;
      host.removeFromParent();
      host.destroy();
    }
    this.drawn = 0;
  }
}
