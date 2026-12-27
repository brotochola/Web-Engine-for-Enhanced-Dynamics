// Five things that go wrong, for demoWarnings.mjs to find: ?trouble=1 on toolTruthScene.js.

/** On a worker: a warning, an exception nobody catches, and two things the GPU refuses. */
export function troubleOnAWorker() {
  console.warn('truth: a warning of a worker');
  setTimeout(() => { throw new Error('truth: an exception of a worker'); }, 100);
  drawIntoWhatItReads();
  writeWhereItMayNot();
}

/** On the page. */
export function troubleOnThePage() {
  console.error('truth: an error of the page');
}

/** WebGPU: a write into a buffer that was not made to be written. */
async function writeWhereItMayNot() {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  device.queue.writeBuffer(buffer, 0, new Uint8Array(16));
}

/** WebGL: a draw that reads the texture it draws into. The browser's own check lets it through, the GPU's process does not. */
function drawIntoWhatItReads() {
  const gl = new OffscreenCanvas(4, 4).getContext('webgl2');
  const program = gl.createProgram();
  const texts = [
    [gl.VERTEX_SHADER, '#version 300 es\nvoid main() { gl_Position = vec4(0, 0, 0, 1); gl_PointSize = 1.0; }'],
    [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float; uniform sampler2D t; out vec4 c; void main() { c = texture(t, vec2(0.5)); }'],
  ];
  for (const [type, text] of texts) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.drawArrays(gl.POINTS, 0, 1);
  gl.getError();
}
