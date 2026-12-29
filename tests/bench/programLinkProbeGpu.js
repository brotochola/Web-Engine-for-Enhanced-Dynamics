// The Pixi worker's WebGPU pipelines, for tests/bench/programLinkProbe.mjs, beside programLinkProbeGl.js (whose record it
// fills, and which is imported first). WebGPU has no link to wait for in the worker: createRenderPipeline returns at once
// and the GPU process compiles it before it runs the commands that come after, so a pipeline made in play shows as a frame
// whose submit is late. Each pipeline: its label, when it was asked for, and whether ahead (the Async call) with the time it
// took. Each submit: when it was made and when the GPU had done it (onSubmittedWorkDone).
const probe = self.__programLinkProbe;
probe.pipelines = [];
/** Flat: when each submit was made and when its work was done (-1 while it is not). */
probe.submits = [];

const nameOf = (desc) => {
  const entries = [desc.vertex, desc.fragment, desc.compute].filter(Boolean).map((stage) => stage.entryPoint ?? 'main').join(' + ');
  return desc.label ? `${desc.label} (${entries})` : entries;
};

if (self.GPUDevice) {
  const device = GPUDevice.prototype;
  for (const kind of ['createRenderPipeline', 'createComputePipeline']) {
    const make = device[kind];
    device[kind] = function (desc) {
      probe.pipelines.push({ name: nameOf(desc), at: performance.now(), ahead: false, ms: -1 });
      return make.call(this, desc);
    };
    const makeAhead = device[`${kind}Async`];
    device[`${kind}Async`] = function (desc) {
      const pipeline = { name: nameOf(desc), at: performance.now(), ahead: true, ms: -1 };
      probe.pipelines.push(pipeline);
      const built = makeAhead.call(this, desc);
      built.then(() => { pipeline.ms = performance.now() - pipeline.at; }, () => {});
      return built;
    };
  }
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (buffers) {
    submit.call(this, buffers);
    const k = probe.submits.push(performance.now(), -1) - 1;
    this.onSubmittedWorkDone().then(() => { probe.submits[k] = performance.now(); }, () => {});
  };
  for (const encoder of [GPURenderPassEncoder.prototype, GPURenderBundleEncoder.prototype]) {
    for (const name of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']) {
      const draw = encoder[name];
      encoder[name] = function (...args) {
        if (probe.firstDrawAt < 0) probe.firstDrawAt = performance.now();
        probe.draws++;
        return draw.apply(this, args);
      };
    }
  }
}
