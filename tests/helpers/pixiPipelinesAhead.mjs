// Pixi's WebGPU pipeline system (the vendored one, scripts/buildPixi.mjs's weedPipelineAhead with it) over a fake device
// that logs how each render pipeline was made, and render targets as Pixi's RenderTargetSystem hands them to it: for
// the tests of the pipelines built ahead (SST-7 step 3, E-495, E-660).

import { PipelineSystem } from '../../src/vendor/pixi.min.js';

/** A WebGPU device that logs each pipeline: how it was made (sync: in a frame; async: ahead), its label, format, depth, blend. */
export function fakePipelineDevice() {
  const made = [];
  const record = (how, d) => {
    const target = d.fragment.targets[0];
    const p = { how, label: d.label, format: target.format, depth: d.depthStencil?.format ?? null, blend: target.blend ?? null };
    made.push(p);
    return p;
  };
  return {
    made,
    createShaderModule: (d) => ({ code: d.code }),
    createRenderPipeline: (d) => record('sync', d),
    createRenderPipelineAsync: async (d) => record('async', d),
  };
}

/** Pixi's PipelineSystem on `device`; its colour targets name the blend mode a blended draw asks for (none on an integer format). */
export function pixiPipelineSystem(device) {
  const renderer = {
    state: {
      getColorTargets: (state, formats) => formats.map((format) => ({ format, blend: state.blend && !/int$/.test(format) ? state.blendMode : undefined })),
    },
    renderTarget: { isFrontFaceInverted: (renderTarget, flipY) => !!flipY },
    shader: { getProgramData: () => ({ pipeline: 'layout' }) },
    limits: { supportsOverrideConstants: true },
  };
  const system = new PipelineSystem(renderer);
  system.contextChange({ device });
  return system;
}

/** A render target as Pixi's RenderTarget gives it to the pipeline system: its colour formats, depth, flip. */
export function fakeTarget(format, depthFormat = null, depthReadOnly = false) {
  return {
    colorAttachments: [{ texture: { format, source: { antialias: false } } }],
    depthStencilAttachment: depthFormat ? { texture: { format: depthFormat }, depthReadOnly } : undefined,
    flipY: false,
  };
}

/**
 * Render targets by surface, as RenderTargetSystem.getRenderTarget makes them: a texture's (its source's) the first time
 * it is asked for, kept until the source is destroyed (Pixi's _onRenderSurfaceDestroy); `canvas` is the canvas's.
 */
export function surfaceTargets(canvas, canvasTarget) {
  const kept = new Map([[canvas, canvasTarget]]);
  return {
    kept,
    getRenderTarget(surface) {
      if (surface === canvas) return canvasTarget;
      const source = surface.source ?? surface;
      let target = kept.get(source);
      if (target === undefined) {
        target = { colorAttachments: [{ texture: source }], depthStencilAttachment: undefined, flipY: false };
        kept.set(source, target);
        source.once('destroy', () => kept.delete(source));
      }
      return target;
    },
  };
}

/**
 * The pipelines Pixi makes when it draws `geometry` by `program` in `state` into `target` (none: it found one), its mesh
 * pipe giving a blended state `blendMode` first (MeshPipe.execute).
 */
export function pipelinesMadeByDraw(system, device, { geometry, program, state, target, blendMode }) {
  if (state.blend) state.blendMode = blendMode;
  system.setRenderTarget(target);
  const before = device.made.length;
  system.getPipeline(geometry, program, state);
  return device.made.slice(before);
}
