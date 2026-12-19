// N-706: a WebGPU device lost while its application runs is a loss the page hears of (N-301's restart), whatever its
// reason: Chromium reports a lost GPU process as 'destroyed'. Only the engine's own teardown is not: releaseSceneResources
// lets go of the application before it destroys it, and a loss after that is the old scene's. Pixi's init is faked (Node
// has no GPU): what is checked is what the worker does with the device's lost promise.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Application, RendererType } from '../../src/vendor/pixi.min.js';
import { loadWorker, postedMessages, quietly } from '../bench/workerHarness.mjs';

// webgpuGpu may ask a throwaway WebGL context for the GPU's name; Node has none.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

// A worker's global, which Pixi's resize plugin lets go of when its application is destroyed.
globalThis.removeEventListener ??= () => {};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');

/** A WebGPU device: its lost promise, which the browser resolves (lose) or destroy() does, as a real one's. */
function fakeDevice() {
  let lose;
  const lost = new Promise((resolve) => {
    lose = resolve;
  });
  return {
    lost,
    lose,
    destroyed: false,
    addEventListener() {},
    destroy() {
      this.destroyed = true;
      lose({ reason: 'destroyed', message: 'Device was destroyed.' });
    },
  };
}

/** A renderer of its own, its Pixi application up on WebGPU over `device` (given to Pixi: its renderer leaves it be). */
async function rendererOn(device) {
  const px = new shared.constructor({ postMessage: (m) => self.postMessage(m), onmessage: null });
  px.canvasView = { width: 640, height: 360 };
  px.canvasWidth = 640;
  px.canvasHeight = 360;
  px._useWebGpu = true;
  const saved = Application.prototype.init;
  Application.prototype.init = async function init(options) {
    // What Pixi's resize plugin's init sets (its destroy calls it), which this init skips.
    this._cancelResize = () => {};
    this.renderer = {
      type: RendererType.WEBGPU,
      gpu: { device, adapter: { info: { vendor: 'nvidia', architecture: 'turing', description: 'Fake GPU' } } },
      width: options.width,
      height: options.height,
      resize() {},
      destroy() {},
    };
  };
  try {
    await quietly(() => px._initPixiApp({ renderer: {}, debug: {} }, 'webgpu'));
  } finally {
    Application.prototype.init = saved;
  }
  assert.ok(px.pixiApp && px.pixiApp.renderer.gpu.device === device, 'Pixi is up on the device');
  return px;
}

/** The gpuLost messages posted while `fn` ran and the lost promise's handler after it, and the warnings. */
async function lossesDuring(fn) {
  const start = postedMessages().length;
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await fn();
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    console.warn = warn;
  }
  return { lost: postedMessages().slice(start).filter((m) => m && m.msg === 'gpuLost'), warnings };
}

for (const reason of ['destroyed', 'unknown']) {
  test(`N-706: a device the browser loses with reason '${reason}' while the scene runs restarts it (N-301), with a warning`, async () => {
    const device = fakeDevice();
    const px = await rendererOn(device);
    const { lost, warnings } = await lossesDuring(() => device.lose({ reason, message: 'GPU connection lost.' }));
    assert.deepEqual(lost, [{ msg: 'gpuLost', backend: 'webgpu' }]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], new RegExp(`the WebGPU device was lost \\(${reason}: GPU connection lost\\.\\)`));
    assert.ok(px.pixiApp !== null);
  });
}

for (const reason of ['destroyed', 'unknown']) {
  test(`N-706: a device lost (reason '${reason}') after the scene's end is the old scene's: the page hears of no loss`, async () => {
    const device = fakeDevice();
    const px = await rendererOn(device);
    const { lost, warnings } = await lossesDuring(async () => {
      await px.releaseSceneResources();
      device.lose({ reason, message: 'GPU connection lost.' });
    });
    assert.equal(px.pixiApp, null);
    assert.deepEqual(lost, []);
    assert.deepEqual(warnings, []);
  });
}

test("the scene's end destroys the device after Pixi's application (Pixi leaves one it was given), and the page hears of no loss", async () => {
  const device = fakeDevice();
  const px = await rendererOn(device);
  const order = [];
  const destroyApp = px.pixiApp.destroy;
  px.pixiApp.destroy = function (...args) {
    order.push(device.destroyed ? 'application after the device' : 'application');
    return destroyApp.apply(this, args);
  };
  const { lost, warnings } = await lossesDuring(() => px.releaseSceneResources());
  assert.equal(device.destroyed, true, 'the device destroyed');
  assert.deepEqual(order, ['application'], 'after the application');
  assert.deepEqual(lost, []);
  assert.deepEqual(warnings, []);
});

test("N-301's test hook: loseGpuForTest destroys the running device, and that is a loss", async () => {
  const device = fakeDevice();
  const px = await rendererOn(device);
  const { lost } = await lossesDuring(() => px.handleCustomMessage({ msg: 'loseGpuForTest', restoreAfterMs: 0 }));
  assert.deepEqual(lost, [{ msg: 'gpuLost', backend: 'webgpu' }]);
});
