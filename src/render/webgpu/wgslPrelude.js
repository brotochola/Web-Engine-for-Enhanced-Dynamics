import { RESERVED_LOOK_UNIFORMS } from '../../core/layer.js';
import { PIXI_GROUPS_WGSL } from '../shaderChunks.js';

/**
 * Engine WGSL preludes. Structs are generated from the layer uniform map so
 * the JS SAB layout and the WGSL layout can never drift. Scene shaders must
 * NOT declare FrameData / Body / CustomUniforms / GlobalUniforms /
 * LocalUniforms / VertexOut or the frame / customUniforms / uTexture /
 * uSampler bindings — the guards throw a WeedJS error naming what to delete.
 */

/**
 * Fixed FrameData prefix fields (all f32). Keep in sync with
 * ComputeLayer._writeParams and ENGINE_FRAME_PREFIX_FLOATS.
 */
export const FRAME_PREFIX_FIELDS = [
  'dt',
  'texW',
  'texH',
  'cameraX',
  'cameraY',
  'zoom',
  'shapeCount',
  'canvasW',
  'canvasH',
  'worldW',
  'worldH',
  'time',
  'prevCameraX',
  'prevCameraY',
  'prevZoom',
  'particleCount',
];

const WGSL_TYPE_RE = /^(f32|i32|u32|vec[234]<f32>)$/;

const COMPUTE_REDECLARE_RE =
  /struct\s+(FrameData|SimParams|Body|LfParticle|ShapeDescriptor)\s*\{|var\s*<\s*uniform\s*>\s*(frame|sim)\s*:/;

const LOOK_REDECLARE_RE =
  /struct\s+(GlobalUniforms|LocalUniforms|CustomUniforms|VertexOut)\s*\{|var\s*<\s*uniform\s*>\s*(globalUniforms|localUniforms|customUniforms)\s*:|var\s+(uTexture|uSampler|uScene)\s*:/;

function tailLines(uniformMap, uniformTypes, indent, skipReserved) {
  if (!uniformMap) return '';
  const entries = Object.entries(uniformMap).sort((a, b) => a[1].offset - b[1].offset);
  let out = '';
  for (let i = 0; i < entries.length; i++) {
    const name = entries[i][0];
    if (skipReserved && name in RESERVED_LOOK_UNIFORMS) continue;
    const entry = entries[i][1];
    let type = uniformTypes && uniformTypes[name];
    if (!type || !WGSL_TYPE_RE.test(type)) {
      type = entry.size > 1 ? `vec${entry.size}<f32>` : 'f32';
    }
    out += `${indent}${name}: ${type},\n`;
  }
  return out;
}

/** FrameData (engine prefix + scene uniforms only; reserved look names stay on CustomUniforms). */
export function buildComputePrelude(uniformMap, uniformTypes) {
  let s = 'struct FrameData {\n';
  for (let i = 0; i < FRAME_PREFIX_FIELDS.length; i++) {
    s += `  ${FRAME_PREFIX_FIELDS[i]}: f32,\n`;
  }
  s += tailLines(uniformMap, uniformTypes, '  ', true);
  s += '}\n';
  s += '@group(0) @binding(0) var<uniform> frame: FrameData;\n\n';
  // Matches BODY_FLOATS pack in box2dBodyPack.js (16 floats).
  s += 'struct Body {\n';
  s += '  posX: f32,\n  posY: f32,\n  cosA: f32,\n  sinA: f32,\n';
  s += '  halfW: f32,\n  halfH: f32,\n  shapeKind: f32,\n  flags: f32,\n';
  s += '  velX: f32,\n  velY: f32,\n  omega: f32,\n';
  s += '  vertStart: f32,\n  vertCount: f32,\n';
  s += '  prevX: f32,\n  prevY: f32,\n  pad: f32,\n';
  s += '}\n\n';
  // Matches PARTICLE_FLOATS pack in liquidFunParticlePack.js (8 floats / 32 bytes).
  s += 'struct LfParticle {\n';
  s += '  x: f32,\n  y: f32,\n  vx: f32,\n  vy: f32,\n';
  s += '  userData: u32,\n  _pad0: u32,\n  _pad1: u32,\n  _pad2: u32,\n';
  s += '}\n\n';
  return s;
}

/**
 * Look (fullscreen fragment) header: Pixi mesh groups 0/1, CustomUniforms
 * from the uniform map, fixed group(2) bindings, VertexOut matching
 * fullscreenLook.vert.wgsl.
 */
/**
 * @param {object|null} uniformMap
 * @param {object|null} uniformTypes
 * @param {{ scene?: boolean, source?: boolean, gbuf?: boolean }} [options] scene: bind uScene (DX-POST: the frame before
 *   the first SCREEN pass); source: uSource (DX-LAYERPASSES: what the look's first pass read); gbuf: the G-buffer's maps
 */
export function buildLookPrelude(uniformMap, uniformTypes, options = {}) {
  let s = `${PIXI_GROUPS_WGSL}\n\n`;
  s += 'struct CustomUniforms {\n';
  const tail = tailLines(uniformMap, uniformTypes, '  ');
  s += tail || '  _pad: f32,\n';
  s += '}\n';
  s += '@group(2) @binding(0) var<uniform> customUniforms: CustomUniforms;\n';
  s += '@group(2) @binding(1) var uTexture: texture_2d<f32>;\n';
  s += '@group(2) @binding(2) var uSampler: sampler;\n';
  // The textures the look reads besides uTexture, in lookGpuProgram's order.
  let at = 3;
  if (options.scene === true) s += `@group(2) @binding(${at++}) var uScene: texture_2d<f32>;\n`;
  if (options.source === true) s += `@group(2) @binding(${at++}) var uSource: texture_2d<f32>;\n`;
  // DX-GBUFSHADER: a SCREEN pass that names them reads the frame's G-buffer (textureLoad: the face map, the ids map).
  if (options.gbuf === true) {
    s += `@group(2) @binding(${at}) var uGbufFace: texture_2d<f32>;\n`;
    s += `@group(2) @binding(${at + 1}) var uGbufIds: texture_2d<f32>;\n`;
    s += 'fn gbufTexel(uv: vec2<f32>) -> vec2<i32> {\n';
    s += '  let size = vec2<i32>(textureDimensions(uGbufIds));\n';
    s += '  return clamp(vec2<i32>(uv * vec2<f32>(size)), vec2<i32>(0, 0), size - vec2<i32>(1, 1));\n';
    s += '}\n';
  }
  s += '\n';
  s += 'struct VertexOut {\n';
  s += '  @builtin(position) position: vec4<f32>,\n';
  s += '  @location(0) vTextureCoord: vec2<f32>,\n';
  s += '}\n\n';
  return s;
}

export function prependComputePrelude(code, uniformMap, uniformTypes) {
  const m = COMPUTE_REDECLARE_RE.exec(code);
  if (m) {
    throw new Error(
      `WeedJS: compute shader declares "${m[0]}" — the engine prelude generates FrameData, Body, LfParticle and the "frame" binding. Delete the declaration and use frame.<field>.`
    );
  }
  return buildComputePrelude(uniformMap, uniformTypes) + code;
}

export function prependLookPrelude(code, uniformMap, uniformTypes, options = {}) {
  const m = LOOK_REDECLARE_RE.exec(code);
  if (m) {
    throw new Error(
      `WeedJS: look shader declares "${m[0]}" — the engine prelude generates GlobalUniforms, LocalUniforms, CustomUniforms, VertexOut and the customUniforms/uTexture/uSampler bindings. Delete the declaration.`
    );
  }
  return buildLookPrelude(uniformMap, uniformTypes, options) + code;
}

const WORLD_RECT_VERT = `${PIXI_GROUPS_WGSL}

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vWorld: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>) -> VertexOut {
  var out: VertexOut;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(aPosition, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  out.vWorld = aPosition;
  return out;
}
`;

function textureWgslType(format) {
  if (format === 'r8uint' || format === 'rgba8uint') return 'texture_2d<u32>';
  return 'texture_2d<f32>';
}

/** Engine world-rect vertex plus the scene fragment. Textures are bound by name. */
export function buildWorldRectWgsl(code, uniformMap, uniformTypes, textures) {
  const m = LOOK_REDECLARE_RE.exec(code);
  if (m) {
    throw new Error(
      `WeedJS: world-rect shader declares "${m[0]}" — the engine prelude generates GlobalUniforms, LocalUniforms, CustomUniforms, VertexOut and the picture bindings. Delete the declaration.`
    );
  }
  let s = WORLD_RECT_VERT;
  s += 'struct CustomUniforms {\n';
  const tail = tailLines(uniformMap, uniformTypes, '  ');
  s += tail || '  _pad: f32,\n';
  s += '}\n';
  s += '@group(2) @binding(0) var<uniform> customUniforms: CustomUniforms;\n';
  const list = textures || [];
  for (let i = 0; i < list.length; i++) {
    const tex = list[i];
    s += `@group(2) @binding(${i + 1}) var ${tex.name}: ${textureWgslType(tex.format)};\n`;
  }
  s += '\n';
  return s + code;
}

function stripWgslCommentsSameLength(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

function lineAt(src, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

function matchDelim(text, start, open, close) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseWgslParamNames(params) {
  const cleaned = params.replace(/@\w+(?:\s*\([^)]*\))?/g, ' ');
  const names = [];
  const parts = cleaned.split(',');
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/\b([A-Za-z_]\w*)\s*:/);
    if (m) names.push(m[1]);
  }
  return names;
}

function scanWgslFnUseBeforeDeclare(body, paramNames, lineBaseSrc, bodyStart) {
  const declAt = new Map();
  const declRe = /\b(?:let|var|const)\s+([A-Za-z_]\w*)/g;
  let d;
  while ((d = declRe.exec(body))) {
    if (!declAt.has(d[1])) declAt.set(d[1], d.index);
  }
  const issues = [];
  let i = 0;
  while (i < body.length) {
    const c = body.charCodeAt(i);
    if (c === 46) {
      i++;
      while (i < body.length && body.charCodeAt(i) <= 32) i++;
      while (i < body.length && /[A-Za-z0-9_]/.test(body[i])) i++;
      continue;
    }
    // A number (1e-4, 2.5f, 0x1Fu, 0x1p-3): its letters are no names (`max(d, 1e-4)` before a `let e` is no use of e).
    if (c >= 48 && c <= 57) {
      const exponent = body[i] === '0' && (body[i + 1] === 'x' || body[i + 1] === 'X') ? /[pP]/ : /[eE]/;
      i++;
      while (i < body.length) {
        if (/[A-Za-z0-9_.]/.test(body[i])) i++;
        else if ((body[i] === '-' || body[i] === '+') && exponent.test(body[i - 1])) i++;
        else break;
      }
      continue;
    }
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95) {
      let j = i + 1;
      while (j < body.length && /[A-Za-z0-9_]/.test(body[j])) j++;
      const name = body.slice(i, j);
      const at = declAt.get(name);
      if (at !== undefined && i < at && !paramNames.has(name)) {
        const before = body.slice(Math.max(0, i - 6), i);
        if (!/\b(?:let|var|const)\s+$/.test(before)) {
          issues.push({ name, line: lineAt(lineBaseSrc, bodyStart + i) });
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return issues;
}

/**
 * Cheap WGSL check: identifiers used in a function before their `let`/`var`/`const`
 * in that same function. Catches `p.userData` before `let p = ...` without a GPU compiler.
 * Does not resolve globals — only names that ARE declared later in the function.
 */
export function findWgslUseBeforeDeclare(source) {
  const text = stripWgslCommentsSameLength(source);
  const issues = [];
  const fnRe = /\bfn\s+[A-Za-z_]\w*\s*\(/g;
  let m;
  while ((m = fnRe.exec(text))) {
    const parenStart = m.index + m[0].length - 1;
    const paramsEnd = matchDelim(text, parenStart, '(', ')');
    if (paramsEnd < 0) break;
    const braceStart = text.indexOf('{', paramsEnd);
    if (braceStart < 0) break;
    const braceEnd = matchDelim(text, braceStart, '{', '}');
    if (braceEnd < 0) break;
    const paramNames = new Set(parseWgslParamNames(text.slice(parenStart + 1, paramsEnd)));
    const body = text.slice(braceStart, braceEnd + 1);
    issues.push(...scanWgslFnUseBeforeDeclare(body, paramNames, text, braceStart));
    fnRe.lastIndex = braceEnd + 1;
  }
  return issues;
}
