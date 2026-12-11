// The WASM particle list build (E-80): loads particleLists.wasm onto the particle memory and builds
// the published active and visible lists there, as buildActiveAndVisibleListBuffers, its turned
// loop or buildActiveListBuffers (no camera yet) would. The integrate reads the published active
// list's indices, so the particle worker keeps no copy of its own. The screen test is in float32. E-129: a pool
// past 65 535 slots, whose memory lays the lists out at 4 bytes a slot (layout.slotBytes 4), binds the _u32 export of
// each build. The parity tests put the double-precision builds in their place (tests/helpers/doubleKernels.mjs).

import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';


/**
 * Bind the kernel for a ParticleComponent whose buffer is `memory`'s.
 * @param {WebAssembly.Memory} memory
 * @param {Record<string, number>} layout createParticleMemory's layout
 * @param {typeof import('../components/particleComponent.js').ParticleComponent} pc
 */
export async function bindParticleLists(memory, layout, pc) {
  const wide = layout.slotBytes === 4;
  const [build, buildTurned, buildActive] = ['build_lists_f32x4', 'build_lists_turned_f32x4', 'build_active']
    .map((name) => (wide ? `${name}_u32` : name));
  const k = await loadWasmKernel('particleLists', engineWasmUrl, memory, [build, buildTurned, buildActive]);
  if (pc.sharedBuffer !== memory.buffer) throw new Error('ParticleComponent is not in the particle memory');
  return {
    slotBytes: wide ? 4 : 2,
    build: k[build],
    buildTurned: k[buildTurned],
    buildActive: k[buildActive],
    activeByte: pc.active.byteOffset,
    xByte: pc.x.byteOffset,
    yByte: pc.y.byteOffset,
    zByte: pc.z.byteOffset,
    flatByte: pc.flat.byteOffset,
    viewByte: pc.viewMode.byteOffset,
    onScreenByte: pc.isItOnScreen.byteOffset,
    activeListByte: layout.activeListByte,
    visibleListByte: layout.visibleListByte,
  };
}

/**
 * buildActiveAndVisibleListBuffers (rotation 0) or its turned loop through the kernel, over the
 * first `maxParticles` slots. The turned loop's terms are computed as JS computes them.
 * Each particle is tested where it is drawn: a px of its height z lifts it `heightScaleY` (the camera's) world px,
 * unless it is flat or zenithal.
 * @returns {number} the active count
 */
export function buildParticleListsWasm(b, maxParticles, cameraBounds, rotation, canvasWidth, canvasHeight, cullingRatio, heightScaleY) {
  const camZoom = cameraBounds.zoom;
  const lift = heightScaleY * camZoom;
  if (!rotation) {
    return b.build(
      b.activeByte, b.xByte, b.yByte, b.zByte, b.flatByte, b.viewByte, b.onScreenByte, maxParticles,
      b.activeListByte, b.visibleListByte,
      camZoom, cameraBounds.cameraOffsetX, cameraBounds.cameraOffsetY,
      cameraBounds.minX, cameraBounds.maxX, cameraBounds.minY, cameraBounds.maxY, lift,
    );
  }
  const halfCw = canvasWidth * 0.5;
  const halfCh = canvasHeight * 0.5;
  const marginScale = camZoom < 1 ? camZoom : 1;
  return b.buildTurned(
    b.activeByte, b.xByte, b.yByte, b.zByte, b.flatByte, b.viewByte, b.onScreenByte, maxParticles,
    b.activeListByte, b.visibleListByte,
    camZoom, cameraBounds.cameraOffsetX, cameraBounds.cameraOffsetY, halfCw, halfCh,
    Math.cos(rotation), Math.sin(rotation),
    halfCw + canvasWidth * cullingRatio * marginScale, halfCh + canvasHeight * cullingRatio * marginScale, lift,
  );
}

/** buildActiveListBuffers through the kernel (the camera is not ready); the visible count is 0. */
export function buildActiveParticleListWasm(b, maxParticles) {
  return b.buildActive(b.activeByte, maxParticles, b.activeListByte, b.visibleListByte);
}
