// E-177: a keyed sprite batch's changed statics into its statics texture on WebGL. The keyed pack lists them as updates
// (gpuPack.c pack_sprites_keyed_rows: three texels' words, then the key, GPU_KEYED_ROW_WORDS u32 each); this draws each one
// as the 3 x 1 rectangle of its key's texels (spriteIndexed.js: three RGBA32UI texels a statics row, STATICS_TEX_ROW
// rows a texture row), instanced over a buffer holding the updates, into a framebuffer over the texture. Integer render
// targets do not blend, and the rectangles of one draw land in order, so a key's last update is the one it keeps. Raw
// GL, as the record textures are filled: every binding and switch it touches goes back as it was, since Pixi caches
// them (the viewport and the framebuffer too). The color mask and the viewport come from Pixi's caches, not from GL:
// Chrome answers either query with a round trip to the GPU process, and the first query of a frame waits there for
// every command queued before it (1.1 ms a frame in Predator).
// E-189: the texture updates (gpuPack.c KEYED_TEX_WORDS: a key's row, then its words 4 and 6) are a second draw, a
// 1 x 1 rectangle at the row's second texel with only its red and blue channels written (spriteIndexed.js weedS1.x and
// weedS1.z: DX-GPUANIM phase 4's animation record, or the depth term and the texture's word): 12 bytes instead of 64.
// N-521: the tint updates (gpuPack.c KEYED_TINT_WORDS: a key's row, then its packed tint word, weedS1.y) are a third draw,
// a point each at the row's second texel with only its green channel written: 8 bytes instead of 64.
// DX-ONEPATH: a by-row keyed batch's pose texture (spriteIndexed.js: the queue's x, y, rotC and rotS columns and,
// DX-WORLD3D 1b, the rows' lifts as POSE_BLOCKS blocks of RGBA32UI texels, four rows a texel) takes the quads of rows
// whose poses changed (gpuPack.c keyed_pose_diff's records: the quad, then its texel of each block) the same way:
// POSE_BLOCKS points a record, one a block, each the texel's four words (scatterPosesGl).

import {
  GPU_KEYED_POSE_RECORD_WORDS, GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS, GPU_KEYED_TINT_WORDS,
} from '../gpuPackClient.js';
import { POSE_BLOCKS } from '../gpuQueueLayout.js';
import {
  POSE_ROW_FLOATS, POSE_TEX_TEXELS, STATICS_TEXELS_PER_ROW, STATICS_TEX_ROW, STATICS_TEX_ROW_SHIFT,
} from '../spriteIndexed.js';

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec4 aS0;
layout(location = 1) in uvec4 aS1;
layout(location = 2) in uvec4 aS2;
layout(location = 3) in uvec4 aKey;
layout(location = 4) in vec2 aCorner;
uniform vec2 uSize;
flat out uvec4 vS0;
flat out uvec4 vS1;
flat out uvec4 vS2;
flat out int vX0;
void main() {
  int row = int(aKey.x);
  int x0 = (row & ${STATICS_TEX_ROW - 1}) * ${STATICS_TEXELS_PER_ROW};
  int y0 = row >> ${STATICS_TEX_ROW_SHIFT};
  vec2 p = vec2(float(x0), float(y0)) + aCorner * vec2(${STATICS_TEXELS_PER_ROW}.0, 1.0);
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
  vS0 = aS0;
  vS1 = aS1;
  vS2 = aS2;
  vX0 = x0;
}
`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in uvec4 vS0;
flat in uvec4 vS1;
flat in uvec4 vS2;
flat in int vX0;
out uvec4 outValue;
void main() {
  int t = int(gl_FragCoord.x) - vX0;
  outValue = t == 0 ? vS0 : (t == 1 ? vS1 : vS2);
}
`;

const TEX_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec3 aTex;
layout(location = 1) in vec2 aCorner;
uniform vec2 uSize;
flat out uvec2 vWords;
void main() {
  int row = int(aTex.x);
  int x0 = (row & ${STATICS_TEX_ROW - 1}) * ${STATICS_TEXELS_PER_ROW} + 1;
  int y0 = row >> ${STATICS_TEX_ROW_SHIFT};
  vec2 p = vec2(float(x0), float(y0)) + aCorner;
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
  vWords = aTex.yz;
}
`;

const TEX_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in uvec2 vWords;
out uvec4 outValue;
void main() {
  outValue = uvec4(vWords.x, 0u, vWords.y, 0u);
}
`;

// N-521: a tint update a point (a vertex each, no instancing), its texel's green channel.
const TINT_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec2 aTint;
uniform vec2 uSize;
flat out uint vWord;
void main() {
  int row = int(aTint.x);
  int x = (row & ${STATICS_TEX_ROW - 1}) * ${STATICS_TEXELS_PER_ROW} + 1;
  int y = row >> ${STATICS_TEX_ROW_SHIFT};
  gl_Position = vec4((vec2(float(x), float(y)) + 0.5) / uSize * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vWord = aTint.y;
}
`;

const TINT_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in uint vWord;
out uvec4 outValue;
void main() {
  outValue = uvec4(0u, vWord, 0u, 0u);
}
`;

// A texture row of the pose texture holds POSE_TEX_TEXELS quads of one block: a quad's texel x and its row within a block.
const POSE_QUAD_SHIFT = Math.log2(POSE_TEX_TEXELS);

const POSE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uint aQuad;
layout(location = 1) in uvec4 aX;
layout(location = 2) in uvec4 aY;
layout(location = 3) in uvec4 aC;
layout(location = 4) in uvec4 aS;
layout(location = 5) in uvec4 aL;
layout(location = 6) in float aBlock;
uniform vec2 uSize;
uniform int uBlockRows;
flat out uvec4 vValue;
void main() {
  int b = int(aBlock + 0.5);
  int q = int(aQuad);
  vec2 p = vec2(float(q & ${POSE_TEX_TEXELS - 1}), float((q >> ${POSE_QUAD_SHIFT}) + b * uBlockRows)) + 0.5;
  gl_Position = vec4(p / uSize * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vValue = b == 0 ? aX : (b == 1 ? aY : (b == 2 ? aC : (b == 3 ? aS : aL)));
}
`;

const POSE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
flat in uvec4 vValue;
out uvec4 outValue;
void main() {
  outValue = vValue;
}
`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WeedJS: the keyed sprites' statics scatter did not compile: ${log}`);
  }
  return shader;
}

/**
 * The scatter's GL objects on `gl`: its program, a vertex array over an update buffer (four uvec4 attributes a
 * record, one record an instance) and the rectangle's six corners (two triangles; an attribute of every vertex, so
 * the draw has one that is not instanced), and a framebuffer.
 * @param {WebGL2RenderingContext} gl
 */
function link(gl, vertex, fragment) {
  const program = gl.createProgram();
  const vs = compile(gl, gl.VERTEX_SHADER, vertex);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragment);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`WeedJS: the keyed sprites' statics scatter did not link: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

export function createStaticsScatterGl(gl) {
  const program = link(gl, VERTEX, FRAGMENT);
  const texProgram = link(gl, TEX_VERTEX, TEX_FRAGMENT);
  const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
  const prevBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
  const vao = gl.createVertexArray();
  const corners = gl.createBuffer();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 8, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const stride = GPU_KEYED_ROW_WORDS * 4;
  for (let a = 0; a < 4; a++) {
    gl.enableVertexAttribArray(a);
    gl.vertexAttribIPointer(a, 4, gl.UNSIGNED_INT, stride, a * 16);
    gl.vertexAttribDivisor(a, 1);
  }
  // E-189: the texture updates' vertex array, over the same corners.
  const texVao = gl.createVertexArray();
  const texBuffer = gl.createBuffer();
  gl.bindVertexArray(texVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 8, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, texBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 3, gl.UNSIGNED_INT, GPU_KEYED_TEX_WORDS * 4, 0);
  gl.vertexAttribDivisor(0, 1);
  // N-521: the tint updates' vertex array: a record a vertex.
  const tintProgram = link(gl, TINT_VERTEX, TINT_FRAGMENT);
  const tintVao = gl.createVertexArray();
  const tintBuffer = gl.createBuffer();
  gl.bindVertexArray(tintVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, tintBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, GPU_KEYED_TINT_WORDS * 4, 0);
  // DX-ONEPATH: the pose records' vertex array: a record an instance (its quad, then a block's texel words each), the
  // block a point of four, from a buffer of its own (an attribute of every vertex, as the rectangles' corners are).
  const poseProgram = link(gl, POSE_VERTEX, POSE_FRAGMENT);
  const poseVao = gl.createVertexArray();
  const poseBlocks = gl.createBuffer();
  const poseBuffer = gl.createBuffer();
  gl.bindVertexArray(poseVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, poseBlocks);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(Array.from({ length: POSE_BLOCKS }, (_, b) => b)), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(POSE_BLOCKS + 1);
  gl.vertexAttribPointer(POSE_BLOCKS + 1, 1, gl.FLOAT, false, 4, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, poseBuffer);
  const poseStride = GPU_KEYED_POSE_RECORD_WORDS * 4;
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, poseStride, 0);
  gl.vertexAttribDivisor(0, 1);
  for (let a = 1; a <= POSE_BLOCKS; a++) {
    gl.enableVertexAttribArray(a);
    gl.vertexAttribIPointer(a, 4, gl.UNSIGNED_INT, poseStride, a * 16);
    gl.vertexAttribDivisor(a, 1);
  }
  gl.bindVertexArray(prevVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, prevBuffer);
  return {
    gl,
    program,
    vao,
    corners,
    buffer,
    bufferBytes: 0,
    texProgram,
    texVao,
    texBuffer,
    texBufferBytes: 0,
    texSize: gl.getUniformLocation(texProgram, 'uSize'),
    texWidth: 0,
    texHeight: 0,
    // N-521: the tint updates' draw.
    tintProgram,
    tintVao,
    tintBuffer,
    tintBufferBytes: 0,
    tintSize: gl.getUniformLocation(tintProgram, 'uSize'),
    tintWidth: 0,
    tintHeight: 0,
    framebuffer: gl.createFramebuffer(),
    attached: null,
    uSize: gl.getUniformLocation(program, 'uSize'),
    width: 0,
    height: 0,
    // DX-ONEPATH: the pose scatter's, with a framebuffer of its own (the statics' keeps its attachment).
    poseFramebuffer: gl.createFramebuffer(),
    poseAttached: null,
    poseProgram,
    poseVao,
    poseBlocks,
    poseBuffer,
    poseBufferBytes: 0,
    poseSize: gl.getUniformLocation(poseProgram, 'uSize'),
    poseBlockRows: gl.getUniformLocation(poseProgram, 'uBlockRows'),
    poseWidth: 0,
    poseHeight: 0,
  };
}

/**
 * What a scatter changes and puts back, read before it draws (Pixi caches every binding and switch it touches: they go
 * back as they were). The colour mask and the viewport from Pixi's caches, not from GL (see the head of this file).
 */
function saveGlState(gl, renderer) {
  const cached = renderer?.renderTarget?.adaptor?._viewPortCache;
  const colorMask = renderer?.colorMask;
  const mask = colorMask && typeof colorMask._colorMaskCache === 'number' ? colorMask._colorMaskCache : 15;
  return {
    fbo: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
    readFbo: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    viewport: cached ? [cached.x, cached.y, cached.width, cached.height] : gl.getParameter(gl.VIEWPORT),
    program: gl.getParameter(gl.CURRENT_PROGRAM),
    vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
    arrayBuffer: gl.getParameter(gl.ARRAY_BUFFER_BINDING),
    blend: gl.isEnabled(gl.BLEND),
    scissor: gl.isEnabled(gl.SCISSOR_TEST),
    depth: gl.isEnabled(gl.DEPTH_TEST),
    stencil: gl.isEnabled(gl.STENCIL_TEST),
    cull: gl.isEnabled(gl.CULL_FACE),
    colorMask,
    mask,
    masked: mask !== 15,
  };
}

/**
 * DX-ONEPATH: `count` pose records (`records`, gpuPack.c keyed_pose_diff's: GPU_KEYED_POSE_RECORD_WORDS u32 each, not in
 * shared memory) into `texture`, a by-row keyed batch's pose texture: POSE_BLOCKS blocks of `block` floats (spriteIndexed.js
 * poseBlockFloats), POSE_TEX_TEXELS RGBA32UI texels wide, four rows a texel. Each record draws POSE_BLOCKS points, its quad's
 * texel in each block with that block's four words. Integer targets do not blend, and a record is a quad's whole texels,
 * so the points' order does not matter (a quad is listed once a frame). `renderer` as scatterStaticsGl takes it.
 */
export function scatterPosesGl(s, renderer, texture, records, count, block) {
  if (count <= 0) return;
  const gl = s.gl;
  const blockRows = (block / POSE_ROW_FLOATS) | 0;
  const width = POSE_TEX_TEXELS;
  const height = blockRows * POSE_BLOCKS;
  const saved = saveGlState(gl, renderer);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.poseBuffer);
  if (s.poseBufferBytes < records.byteLength) {
    gl.bufferData(gl.ARRAY_BUFFER, records.byteLength, gl.DYNAMIC_DRAW);
    s.poseBufferBytes = records.byteLength;
  }
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, records, 0, count * GPU_KEYED_POSE_RECORD_WORDS);
  gl.bindFramebuffer(gl.FRAMEBUFFER, s.poseFramebuffer);
  if (s.poseAttached !== texture) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    s.poseAttached = texture;
  }
  gl.viewport(0, 0, width, height);
  if (saved.blend) gl.disable(gl.BLEND);
  if (saved.scissor) gl.disable(gl.SCISSOR_TEST);
  if (saved.depth) gl.disable(gl.DEPTH_TEST);
  if (saved.stencil) gl.disable(gl.STENCIL_TEST);
  if (saved.cull) gl.disable(gl.CULL_FACE);
  if (saved.masked) saved.colorMask.setMask(15);
  gl.useProgram(s.poseProgram);
  if (s.poseWidth !== width || s.poseHeight !== height) {
    gl.uniform2f(s.poseSize, width, height);
    gl.uniform1i(s.poseBlockRows, blockRows);
    s.poseWidth = width;
    s.poseHeight = height;
  }
  gl.bindVertexArray(s.poseVao);
  gl.drawArraysInstanced(gl.POINTS, 0, POSE_BLOCKS, count);
  restoreGlState(gl, saved);
}

/** saveGlState's bindings and switches back. */
function restoreGlState(gl, saved) {
  gl.bindVertexArray(saved.vao);
  gl.useProgram(saved.program);
  if (saved.masked) saved.colorMask.setMask(saved.mask);
  if (saved.cull) gl.enable(gl.CULL_FACE);
  if (saved.stencil) gl.enable(gl.STENCIL_TEST);
  if (saved.depth) gl.enable(gl.DEPTH_TEST);
  if (saved.scissor) gl.enable(gl.SCISSOR_TEST);
  if (saved.blend) gl.enable(gl.BLEND);
  const v = saved.viewport;
  gl.viewport(v[0], v[1], v[2], v[3]);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, saved.fbo);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.readFbo);
  gl.bindBuffer(gl.ARRAY_BUFFER, saved.arrayBuffer);
}

/**
 * Draw `count` updates (`updates`, GPU_KEYED_ROW_WORDS u32 each, not in shared memory) into `texture`, a
 * `width` x `height` RGBA32UI texture of statics rows, then E-189's `texCount` texture updates (`texUpdates`,
 * GPU_KEYED_TEX_WORDS u32 each), then N-521's `tintCount` tint updates (`tintUpdates`, GPU_KEYED_TINT_WORDS u32 each).
 * `renderer` is Pixi's WebGL renderer, whose colorMask system and render target adaptor hold the mask and the viewport GL
 * has.
 */
export function scatterStaticsGl(s, renderer, texture, updates, count, width, height, texUpdates = null, texCount = 0,
  tintUpdates = null, tintCount = 0) {
  const gl = s.gl;
  const fbo = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
  const readFbo = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
  const cached = renderer?.renderTarget?.adaptor?._viewPortCache;
  const viewport = cached ? [cached.x, cached.y, cached.width, cached.height] : gl.getParameter(gl.VIEWPORT);
  const program = gl.getParameter(gl.CURRENT_PROGRAM);
  const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
  const arrayBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
  const blend = gl.isEnabled(gl.BLEND);
  const scissor = gl.isEnabled(gl.SCISSOR_TEST);
  const depth = gl.isEnabled(gl.DEPTH_TEST);
  const stencil = gl.isEnabled(gl.STENCIL_TEST);
  const cull = gl.isEnabled(gl.CULL_FACE);
  const colorMask = renderer?.colorMask;
  const mask = colorMask && typeof colorMask._colorMaskCache === 'number' ? colorMask._colorMaskCache : 15;
  const masked = mask !== 15;

  if (count > 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    if (s.bufferBytes < updates.byteLength) {
      gl.bufferData(gl.ARRAY_BUFFER, updates.byteLength, gl.DYNAMIC_DRAW);
      s.bufferBytes = updates.byteLength;
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, updates, 0, count * GPU_KEYED_ROW_WORDS);
  }
  const texDraw = texCount > 0 && texUpdates !== null;
  if (texDraw) {
    gl.bindBuffer(gl.ARRAY_BUFFER, s.texBuffer);
    if (s.texBufferBytes < texUpdates.byteLength) {
      gl.bufferData(gl.ARRAY_BUFFER, texUpdates.byteLength, gl.DYNAMIC_DRAW);
      s.texBufferBytes = texUpdates.byteLength;
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, texUpdates, 0, texCount * GPU_KEYED_TEX_WORDS);
  }
  const tintDraw = tintCount > 0 && tintUpdates !== null;
  if (tintDraw) {
    gl.bindBuffer(gl.ARRAY_BUFFER, s.tintBuffer);
    if (s.tintBufferBytes < tintUpdates.byteLength) {
      gl.bufferData(gl.ARRAY_BUFFER, tintUpdates.byteLength, gl.DYNAMIC_DRAW);
      s.tintBufferBytes = tintUpdates.byteLength;
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, tintUpdates, 0, tintCount * GPU_KEYED_TINT_WORDS);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, s.framebuffer);
  if (s.attached !== texture) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    s.attached = texture;
  }
  gl.viewport(0, 0, width, height);
  if (blend) gl.disable(gl.BLEND);
  if (scissor) gl.disable(gl.SCISSOR_TEST);
  if (depth) gl.disable(gl.DEPTH_TEST);
  if (stencil) gl.disable(gl.STENCIL_TEST);
  if (cull) gl.disable(gl.CULL_FACE);
  if (masked) colorMask.setMask(15);
  if (count > 0) {
    gl.useProgram(s.program);
    if (s.width !== width || s.height !== height) {
      gl.uniform2f(s.uSize, width, height);
      s.width = width;
      s.height = height;
    }
    gl.bindVertexArray(s.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
  }
  if (texDraw) {
    gl.useProgram(s.texProgram);
    if (s.texWidth !== width || s.texHeight !== height) {
      gl.uniform2f(s.texSize, width, height);
      s.texWidth = width;
      s.texHeight = height;
    }
    gl.bindVertexArray(s.texVao);
    // The red and blue channels alone (words 4 and 6): the rest of the texel is the row's own. GL's mask goes back to all
    // four (what Pixi's cache holds here) below.
    gl.colorMask(true, false, true, false);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, texCount);
    gl.colorMask(true, true, true, true);
  }
  if (tintDraw) {
    gl.useProgram(s.tintProgram);
    if (s.tintWidth !== width || s.tintHeight !== height) {
      gl.uniform2f(s.tintSize, width, height);
      s.tintWidth = width;
      s.tintHeight = height;
    }
    gl.bindVertexArray(s.tintVao);
    // The green channel alone (word 5); the mask goes back to all four as above.
    gl.colorMask(false, true, false, false);
    gl.drawArrays(gl.POINTS, 0, tintCount);
    gl.colorMask(true, true, true, true);
  }

  gl.bindVertexArray(vao);
  gl.useProgram(program);
  if (masked) colorMask.setMask(mask);
  if (cull) gl.enable(gl.CULL_FACE);
  if (stencil) gl.enable(gl.STENCIL_TEST);
  if (depth) gl.enable(gl.DEPTH_TEST);
  if (scissor) gl.enable(gl.SCISSOR_TEST);
  if (blend) gl.enable(gl.BLEND);
  gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFbo);
  gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer);
}
