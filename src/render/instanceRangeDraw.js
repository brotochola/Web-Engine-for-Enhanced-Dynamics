// Instance ranges for Pixi meshes: a Geometry with `weedFirstInstance > 0` draws instances
// [weedFirstInstance, weedFirstInstance + instanceCount) instead of starting at 0. Pixi's mesh pipe never passes a
// first instance, so this hooks the last call of each backend once per renderer:
// - WebGPU: the encoder's draw() already takes `firstInstance` (drawIndexed's last argument); the hook sets it.
// - WebGL2: core has no base instance and Pixi bakes each attribute's offset into its VAO. With
//   WEBGL_draw_instanced_base_vertex_base_instance the draw takes the base instance; otherwise the instance
//   attributes are pointed `first * stride` further for the draw, and back after it, so the VAO Pixi cached is
//   left as Pixi made it. Either way gl_InstanceID starts at 0: a program's uWeedFirstInstance gets the range's first
//   instance for its draw (N-189).
// GPU particle layers draw ring slices with it (gpuParticleBatch.js), and the y-sort painter's proxies draw the
// entities batch in chunks (gpuParticleProxies.js).

/**
 * The formats instance attributes use: [components, kind], kind FLOAT (vertexAttribPointer, gl.FLOAT) or UINT / SINT
 * (vertexAttribIPointer, as Pixi binds an integer attribute: N-522, a by-row keyed frame's aInstRow is a uint32).
 */
const FLOAT = 0;
const UINT = 1;
const SINT = 2;
const INSTANCE_FORMATS = Object.freeze({
  float32: [1, FLOAT], float32x2: [2, FLOAT], float32x3: [3, FLOAT], float32x4: [4, FLOAT],
  uint32: [1, UINT], uint32x2: [2, UINT], uint32x3: [3, UINT], uint32x4: [4, UINT],
  sint32: [1, SINT], sint32x2: [2, SINT], sint32x3: [3, SINT], sint32x4: [4, SINT],
});

/**
 * Hook `renderer` once. Returns how ranges are drawn: 'firstInstance' (WebGPU), 'baseInstance' (the WebGL
 * extension) or 'repoint' (the WebGL fallback); null when the renderer has neither hook point.
 * @param {object} renderer a Pixi renderer
 * @param {boolean} useWebGpu
 * @returns {string|null}
 */
export function installInstanceRangeDraw(renderer, useWebGpu) {
  if (!renderer) return null;
  if (renderer.__weedInstanceRange) return renderer.__weedInstanceRange;
  if (useWebGpu) {
    const encoder = renderer.encoder;
    if (!encoder || typeof encoder.draw !== 'function') return null;
    const draw = encoder.draw.bind(encoder);
    encoder.draw = (options) => {
      const geometry = options?.geometry;
      const first = geometry ? geometry.weedFirstInstance | 0 : 0;
      if (first <= 0) return draw(options);
      const before = options.firstInstance;
      options.firstInstance = first;
      try {
        return draw(options);
      } finally {
        options.firstInstance = before;
      }
    };
    renderer.__weedInstanceRange = 'firstInstance';
    return renderer.__weedInstanceRange;
  }
  const geometrySystem = renderer.geometry;
  const gl = renderer.gl;
  if (!geometrySystem || !gl || typeof geometrySystem.draw !== 'function' || typeof geometrySystem.bind !== 'function') {
    return null;
  }
  const bufferSystem = renderer.buffer;
  const ext = gl.getExtension('WEBGL_draw_instanced_base_vertex_base_instance');
  // N-189: gl_InstanceID starts at 0 in each draw, with the base instance or without it. A program that orders by the
  // instance index (pixelDepth.js's painter step) adds uWeedFirstInstance, which no uniform group holds: it is set here
  // for a range's draw and put back to 0 after it.
  const shaderSystem = renderer.shader;
  const firstInstanceLocation = (glProgram) => {
    if (!glProgram || !shaderSystem || typeof shaderSystem._getProgramData !== 'function') return null;
    const uniform = shaderSystem._getProgramData(glProgram)?.uniformData?.uWeedFirstInstance;
    return uniform && uniform.location ? uniform.location : null;
  };
  let program = null;
  const bind = geometrySystem.bind.bind(geometrySystem);
  geometrySystem.bind = (geometry, glProgram) => {
    program = glProgram;
    return bind(geometry, glProgram);
  };
  const draw = geometrySystem.draw.bind(geometrySystem);
  const MODES = { 'point-list': gl.POINTS, 'line-list': gl.LINES, 'line-strip': gl.LINE_STRIP, 'triangle-list': gl.TRIANGLES, 'triangle-strip': gl.TRIANGLE_STRIP };
  // A format the fallback cannot point further leaves the range undrawn (its attributes would read another instance's
  // words): said once per format, so a new attribute does not silently empty every range again (N-522).
  const unknownFormats = new Set();
  const point = (geometry, first) => {
    let ok = true;
    for (const name in geometry.attributes) {
      const attribute = geometry.attributes[name];
      if (!attribute.instance) continue;
      const data = program?._attributeData?.[name];
      if (!data || data.location < 0) continue;
      const layout = INSTANCE_FORMATS[attribute.format];
      if (layout === undefined) {
        ok = false;
        if (!unknownFormats.has(attribute.format)) {
          unknownFormats.add(attribute.format);
          console.warn(`[WeedJS] instance ranges on WebGL: ${name} has format ${attribute.format}, which they cannot point `
            + 'further without WEBGL_draw_instanced_base_vertex_base_instance: those ranges are not drawn');
        }
        continue;
      }
      const glBuffer = bufferSystem.getGlBuffer(attribute.buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, glBuffer.buffer);
      const offset = (attribute.offset | 0) + first * attribute.stride;
      const kind = layout[1];
      if (kind === FLOAT) gl.vertexAttribPointer(data.location, layout[0], gl.FLOAT, false, attribute.stride, offset);
      else gl.vertexAttribIPointer(data.location, layout[0], kind === UINT ? gl.UNSIGNED_INT : gl.INT, attribute.stride, offset);
    }
    return ok;
  };
  geometrySystem.draw = (topology, size, start, instanceCount) => {
    const geometry = geometrySystem._activeGeometry;
    const first = geometry ? geometry.weedFirstInstance | 0 : 0;
    if (first <= 0 || !geometry.indexBuffer) return draw(topology, size, start, instanceCount);
    const count = instanceCount ?? geometry.instanceCount;
    const mode = MODES[topology || geometry.topology] ?? gl.TRIANGLES;
    const bytes = geometry.indexBuffer.data.BYTES_PER_ELEMENT;
    const type = bytes === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    const n = size || geometry.indexBuffer.data.length;
    const offset = (start || 0) * bytes;
    const firstAt = firstInstanceLocation(program);
    if (firstAt !== null) gl.uniform1i(firstAt, first);
    if (ext) {
      ext.drawElementsInstancedBaseVertexBaseInstanceWEBGL(mode, n, type, offset, count, 0, first);
    } else {
      if (point(geometry, first)) gl.drawElementsInstanced(mode, n, type, offset, count);
      point(geometry, 0);
    }
    if (firstAt !== null) gl.uniform1i(firstAt, 0);
    return geometrySystem;
  };
  renderer.__weedInstanceRange = ext ? 'baseInstance' : 'repoint';
  return renderer.__weedInstanceRange;
}
