// N-691: a WGSL shader parsed, reflected and run on the CPU, with no GPU: wgsl_reflect (a devDependency) parses the
// text as WebGPU will (a syntax error throws), names each entry's inputs, outputs and resources, and its WgslDebug runs a
// vertex or fragment entry over the values a test gives, by name. A test then holds what the shader computes, not
// the lines it is written with.
//
// The run is wgsl_reflect's interpreter: each f32 result is rounded to f32 as a GPU rounds it (so `u32(x + 0.5)` of an
// odd whole x past 2^23 reads one high here as there), though a GPU may fuse or reorder: compare with a tolerance. An
// error inside (an unknown name or function, a bad constructor) is logged, not thrown: `runWgsl` throws it. No
// neighbour pixels: fwidth and the derivatives have none to differ from.
import assert from 'node:assert/strict';
import fs from 'node:fs';

// N-699: wgsl_reflect 1.6.0 holds a vector built from a list (a constructor's arguments, a swizzle, an operator's result)
// in a Float32Array unless its type is named vec4u or vec4i, and its own vec2<u32>, vec4<i32> types are named vec2 and
// vec4 (their element type apart): every integer vector it built was floats, so a word past 2^24 lost its low bits
// (a tint's alpha byte, a float's bits before a bitcast) and one past 2^31 went negative. The library is loaded here
// with that one choice made by the element type (u32: Uint32Array, i32: Int32Array), the rest as it ships.
const LIBRARY = new URL(import.meta.resolve('wgsl_reflect/wgsl_reflect.module.js'));
const VECTOR_FLOATS = "'vec2'===t||'vec3'===t||'vec4'===t?this.data=new Float32Array(e)";
const shipped = fs.readFileSync(LIBRARY, 'utf8');
assert.equal(shipped.split(VECTOR_FLOATS).length, 2, 'wgsl_reflect builds an unnamed vector over a Float32Array (the patch below finds its line)');
const patched = shipped.split(VECTOR_FLOATS).join(
  "'vec2'===t||'vec3'===t||'vec4'===t?this.data=new({u32:Uint32Array,i32:Int32Array}[this.typeInfo.format?.name]??Float32Array)(e)",
);
// Its stack frames carry the library's own name (sourceURL), not the data: URL of the whole module.
const { MatrixData, ScalarData, TypedData, VectorData, WgslDebug, WgslExec, WgslReflect } = await import(
  `data:text/javascript;base64,${Buffer.from(`${patched}\n//# sourceURL=${LIBRARY.href}?patched`).toString('base64')}`,
);

// N-699: wgsl_reflect 1.6.0 gives a bool no size in a struct (bool is not host-shareable, and its size table has none), so a
// struct with a bool member (spriteIndexed.js WeedCast) laid its next member over it; and a scalar member it reads stays a
// view of the struct, which select() and if refuse ("expects a bool condition"). A bool takes 4 bytes here, as a u32,
// and a scalar member reads as a scalar over the same bytes (a write through it still writes the struct).
Object.getPrototypeOf(WgslReflect)._typeInfo.bool ??= { align: 4, size: 4 };
const SCALAR_MEMBER = { f32: Float32Array, i32: Int32Array, u32: Uint32Array, bool: Uint32Array };
const getSubData = TypedData.prototype.getSubData;
TypedData.prototype.getSubData = function scalarMember(exec, postfix, context) {
  const out = getSubData.call(this, exec, postfix, context);
  const View = out instanceof TypedData ? SCALAR_MEMBER[out.typeInfo?.name] : undefined;
  return View ? new ScalarData(new View(out.buffer, out.offset, 1), out.typeInfo) : out;
};

// N-699: wgsl_reflect 1.6.0 builds an entry's vec2<u32> or vec4<i32> input over an f32 array (it reads the template's name,
// vec2, as a float vector), so a word past 2^24 lost its low bits (a root's clock word, a float's bits). Such an input
// keeps the integers it was given here.
const makeStageValue = WgslDebug.prototype._makeStageValue;
WgslDebug.prototype._makeStageValue = function exactIntegerInput(type, value) {
  const out = makeStageValue.call(this, type, value);
  const name = type?.getTypeName?.() ?? '';
  const View = /^vec\du$/.test(name) ? Uint32Array : /^vec\di$/.test(name) ? Int32Array : null;
  if (!View || !(out instanceof VectorData) || !(out.data instanceof Float32Array) || typeof value === 'number') return out;
  const given = Array.from(value);
  out.data = View.from(out.data, (v, i) => (i < given.length ? given[i] : v));
  return out;
};

// N-699: wgsl_reflect 1.6.0 writes a matrix times a matrix out row by row, so the product it gives is the true one's
// transpose (a camera times a place ran wrong; a matrix times a vector is right). The product is laid out again here,
// column by column, as WGSL has it: the operator's two operands are caught as the interpreter evaluates them. And it
// shifts right as JS's >> does, typed as the wider operand: a u32's sign bit came in (0x80000000u >> 16u gave 0xffff8000u)
// and an i32 shifted by a u32 came back a u32 (-3 a large one): the shift is redone here as WGSL has it.
const evalBinaryOp = WgslExec.prototype._evalBinaryOpValue;
WgslExec.prototype._evalBinaryOpValue = function evalBinaryOpByColumns(node, context) {
  if (node.operator !== '*' && node.operator !== '>>') return evalBinaryOp.call(this, node, context);
  const operands = [];
  const own = Object.prototype.hasOwnProperty.call(this, 'evalExpression');
  const evaluate = this.evalExpression;
  this.evalExpression = function evaluateOperand(expression, at) {
    const value = evaluate.call(this, expression, at);
    if (expression === node.left || expression === node.right) operands.push(value);
    return value;
  };
  let out;
  try {
    out = evalBinaryOp.call(this, node, context);
  } finally {
    if (own) this.evalExpression = evaluate;
    else delete this.evalExpression;
  }
  if (node.operator === '>>') return shiftRight(this, out, operands);
  // A matrix operand is a MatrixData, or a buffer's view of one (a uniform's member).
  const isMatrix = (v) => v?.typeInfo?.getTypeName().startsWith('mat');
  if (!(out instanceof MatrixData) || operands.length !== 2 || !operands.every(isMatrix)) return out;
  const [, cols, rows] = /^mat(\d)x(\d)/.exec(out.typeInfo.getTypeName()).map(Number);
  const byColumns = new Float32Array(out.data.length);
  for (let col = 0; col < cols; col++) for (let row = 0; row < rows; row++) byColumns[col * rows + row] = out.data[row * cols + col];
  out.data = byColumns;
  return out;
};

// N-699: wgsl_reflect 1.6.0 assigns a vector variable's member by x, y, z or w only: `texel.g = 1.0` did nothing (a read
// of .g, a swizzle's assignment and a struct's member were right). The member is named by its x, y, z or w here for the
// assignment.
const RGBA = { r: 'x', g: 'y', b: 'z', a: 'w' };
const assign = WgslExec.prototype._assign;
WgslExec.prototype._assign = function assignColourMember(node, context) {
  const member = node.variable?.postfix;
  const xyzw = node.operator === '=' && typeof node.variable?.name === 'string' && member && !member.postfix ? RGBA[member.value] : undefined;
  if (!xyzw) return assign.call(this, node, context);
  let data = context.getVariable(node.variable.name)?.value;
  if (data?.reference) data = data.reference;
  if (!(data instanceof VectorData)) return assign.call(this, node, context);
  const colour = member.value;
  member.value = xyzw;
  try {
    return assign.call(this, node, context);
  } finally {
    member.value = colour;
  }
};

// N-699: wgsl_reflect 1.6.0's textureLoad gives a vec4<f32> whatever the texture holds: a texture_2d<u32>'s words came
// back as floats (a bitcast of them read the number, not the bits; a word past 2^24 lost its low bits). A u32 or i32
// texture's texel is a vec4<u32> or vec4<i32> here, its words as they are.
const BUILTINS = Object.getPrototypeOf(new WgslExec('fn weedNone() {}').builtins);
const textureLoad = BUILTINS.TextureLoad;
BUILTINS.TextureLoad = function integerTextureLoad(node, context) {
  const texture = typeof node.args[0]?.name === 'string' ? context.getVariableValue(node.args[0].name) : null;
  const sample = texture?.typeInfo?.format?.name;
  if (sample !== 'u32' && sample !== 'i32') return textureLoad.call(this, node, context);
  const own = Object.prototype.hasOwnProperty.call(this, 'getTypeInfo');
  const typeInfo = this.getTypeInfo;
  this.getTypeInfo = function texelType(name) {
    return typeInfo.call(this, name === 'vec4f' ? `vec4${sample[0]}` : name);
  };
  try {
    return textureLoad.call(this, node, context);
  } finally {
    if (own) this.getTypeInfo = typeInfo;
    else delete this.getTypeInfo;
  }
};

/**
 * A right shift as WGSL has it, from the operands it was given: a u32's (or vecN<u32>'s) with zeros in, an i32's with its
 * sign, typed as its left operand (the interpreter types i32 >> u32 as a u32, which wrapped a negative into a large one).
 */
function shiftRight(exec, out, operands) {
  const [left, right] = operands;
  const type = operands.length === 2 ? left?.typeInfo?.getTypeName() : '';
  const unsigned = type === 'u32' || /^vec\du$/.test(type);
  if (!unsigned && type !== 'i32' && !/^vec\di$/.test(type)) return out;
  const values = Array.from(left.data, (v, i) => {
    const by = right.data[Math.min(i, right.data.length - 1)] & 31;
    return unsigned ? (v >>> 0) >>> by : (v | 0) >> by;
  });
  return type.startsWith('vec') ? exec._makeCwiseData(values, left.typeInfo) : new ScalarData(values[0], left.typeInfo);
}

/** A type as WGSL writes it: `vec2<f32>`, `array<vec4<u32>>`, `TileUniforms`. */
export function wgslTypeName(type) {
  if (!type) return 'void';
  if (type.isArray) return `array<${wgslTypeName(type.format)}${type.count ? `, ${type.count}` : ''}>`;
  if (type.isTemplate && type.format) return `${type.name}<${type.format.name}${type.access ? `, ${type.access}` : ''}>`;
  return type.name;
}

// The last few shaders parsed, by their text: a test runs one program many times, and every run reads its reflection
// (entries, resources, structs) more than once. Read only, never changed by a caller.
const REFLECTED = new Map();
const REFLECTED_KEPT = 8;

/** The shader parsed (a syntax error throws): the same reflection for the same text, while it is among the last few. */
export function wgslReflect(source) {
  let reflect = REFLECTED.get(source);
  if (reflect) {
    REFLECTED.delete(source);
  } else {
    reflect = new WgslReflect(source);
    if (REFLECTED.size >= REFLECTED_KEPT) REFLECTED.delete(REFLECTED.keys().next().value);
  }
  REFLECTED.set(source, reflect);
  return reflect;
}

const entriesOf = (reflect) => [
  ...reflect.entry.vertex.map((e) => ['vertex', e]),
  ...reflect.entry.fragment.map((e) => ['fragment', e]),
  ...reflect.entry.compute.map((e) => ['compute', e]),
];

/** Every entry's name, by stage: { vertex: [...], fragment: [...], compute: [...] }. */
export function wgslEntries(source) {
  const reflect = wgslReflect(source);
  const out = { vertex: [], fragment: [], compute: [] };
  for (const [stage, e] of entriesOf(reflect)) out[stage].push(e.name);
  return out;
}

const io = (list) =>
  Object.fromEntries(list.map((i) => [i.name, { at: i.locationType === 'builtin' ? i.location : Number(i.location), type: wgslTypeName(i.type) }]));

/**
 * An entry's interface: its stage, its inputs and outputs by name ({ at: a location, or a builtin's name; type }), and the
 * module's resources it uses, by name ("group:binding").
 */
export function wgslEntry(source, name) {
  const found = entriesOf(wgslReflect(source)).find(([, e]) => e.name === name);
  assert.ok(found, `the WGSL has an entry ${name}`);
  const [stage, e] = found;
  return {
    stage,
    inputs: io(e.inputs),
    outputs: io(e.outputs),
    resources: Object.fromEntries(e.resources.map((v) => [v.name, `${v.group}:${v.binding}`])),
  };
}

/**
 * How an entry's inputs and outputs interpolate, by name, for those whose declaration says (`@interpolate(flat)`: 'flat').
 * @returns {{ inputs: Record<string, string>, outputs: Record<string, string> }}
 */
export function wgslInterpolation(source, name) {
  const found = entriesOf(wgslReflect(source)).find(([, e]) => e.name === name);
  assert.ok(found, `the WGSL has an entry ${name}`);
  const [, e] = found;
  const inputs = Object.fromEntries(e.inputs.filter((i) => i.interpolation).map((i) => [i.name, i.interpolation]));
  const said = (m) => m.attributes?.find((a) => a.name === 'interpolate')?.value;
  const members = e.returnType?.members ?? [];
  const outputs = Object.fromEntries(members.filter(said).map((m) => [m.name, String(said(m)).split(',')[0]]));
  return { inputs, outputs };
}

/** Every resource the module declares, by name: { at: "group:binding", type, access }. */
export function wgslResources(source) {
  const reflect = wgslReflect(source);
  const out = {};
  for (const v of [...reflect.uniforms, ...reflect.storage, ...reflect.textures, ...reflect.samplers]) {
    out[v.name] = { at: `${v.group}:${v.binding}`, type: wgslTypeName(v.type), access: v.access ?? '' };
  }
  return out;
}

/**
 * The text of the named structs, functions, constants and module variables (a binding's declaration) of a WGSL module, in
 * the order given (one before what uses it): a test runs a few functions of a large program without parsing the rest.
 */
export function wgslPart(source, names) {
  return names.map((name) => {
    const line = new RegExp(`(?:^|\\n)((?:@group\\(\\d+\\) @binding\\(\\d+\\) )?(?:const|var(?:<[^>]*>)?) ${name}\\b[^;]*;)`).exec(source);
    if (line) return line[1];
    const head = new RegExp(`(^|\\n)(struct ${name} \\{|fn ${name}\\()`).exec(source);
    assert.ok(head, `the WGSL has a struct, function, constant or variable ${name}`);
    const from = head.index + head[1].length;
    let depth = 0;
    for (let i = source.indexOf('{', from); i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}' && --depth === 0) return source.slice(from, i + 1);
    }
    throw new Error(`wgslPart: ${name} has no end`);
  }).join('\n') + '\n';
}

/** A struct's members by name: { offset, size, type }, as a uniform or storage buffer lays them out. */
export function wgslStruct(source, name) {
  const struct = wgslReflect(source).getStructInfo(name);
  assert.ok(struct, `the WGSL has a struct ${name}`);
  return Object.fromEntries(struct.members.map((m) => [m.name, { offset: m.offset, size: m.size, type: wgslTypeName(m.type) }]));
}

const SCALAR_VIEW = { f32: Float32Array, u32: Uint32Array, i32: Int32Array, bool: Uint32Array };

/** `value` written into `bytes` at `offset` as `type` lays it out (a mat's columns at their 16-byte stride). */
function writeValue(bytes, offset, type, value, typeInfo) {
  const values = typeof value === 'number' ? [value] : Array.from(value);
  const scalar = typeInfo.isTemplate ? typeInfo.format?.name : typeInfo.name;
  const View = SCALAR_VIEW[scalar];
  if (typeInfo.isArray) {
    const element = typeInfo.format;
    const width = element.size / 4;
    for (let i = 0; i * width < values.length; i++) writeValue(bytes, offset + i * typeInfo.stride, '', values.slice(i * width, (i + 1) * width), element);
    return;
  }
  assert.ok(View, `a value of ${wgslTypeName(typeInfo)} in a buffer`);
  const mat = /^mat(\d)x(\d)$/.exec(typeInfo.name);
  const view = new View(bytes, offset, typeInfo.size / 4);
  if (!mat) {
    view.set(values);
    return;
  }
  const rows = Number(mat[2]);
  const stride = rows === 3 ? 4 : rows;
  assert.equal(values.length, Number(mat[1]) * rows, `${typeInfo.name} takes its columns' values, column by column`);
  for (let c = 0; c < Number(mat[1]); c++) view.set(values.slice(c * rows, (c + 1) * rows), c * stride);
}

/** A buffer for a resource of a struct or array type: an object of member values, packed by the struct's layout. */
function packed(typeInfo, value, size) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  const bytes = new ArrayBuffer(Math.max(size, typeInfo.size || 0));
  if (typeInfo.isStruct) {
    const members = new Map(typeInfo.members.map((m) => [m.name, m]));
    for (const [name, v] of Object.entries(value ?? {})) {
      const member = members.get(name);
      assert.ok(member, `${typeInfo.name} has a member ${name}`);
      writeValue(bytes, member.offset, '', v, member.type);
    }
  } else if (value !== undefined) {
    writeValue(bytes, 0, '', value, typeInfo);
  }
  return bytes;
}

const TEXTURE_FORMAT = { f32: 'rgba32float', u32: 'rgba32uint', i32: 'rgba32sint' };

/**
 * A texture: `data` its rgba texels, row by row (its class picks the format: Float32Array rgba32float, Uint32Array
 * rgba32uint, Int32Array rgba32sint); `layers` for an array texture (the layers' texels one after another); `mips` the
 * levels below the first, each half as wide and tall (at least 1), so textureLoad and textureNumLevels see them.
 */
export function wgslTexture(width, height, data, { layers = 1, mips = [] } = {}) {
  return { width, height, data, layers, mips };
}

const bufferOf = (data) => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

function textureBinding(variable, value) {
  const sampleType = variable.type.format?.name ?? 'f32';
  const { width = 1, height = 1, layers = 1, mips = [] } = value ?? {};
  const data = value?.data ?? new (SCALAR_VIEW[sampleType] ?? Float32Array)(width * height * layers * 4);
  const format = data instanceof Uint32Array ? 'rgba32uint' : data instanceof Int32Array ? 'rgba32sint' : TEXTURE_FORMAT[sampleType] ?? 'rgba32float';
  const descriptor = { size: [width, height, layers], format };
  if (mips.length === 0) return { texture: bufferOf(data), descriptor };
  for (const [i, level] of mips.entries()) {
    const texels = Math.max(1, width >> (i + 1)) * Math.max(1, height >> (i + 1)) * layers;
    assert.equal(level.length, texels * 4, `mip ${i + 1} holds ${texels} texels`);
  }
  return { texture: [data, ...mips].map(bufferOf), descriptor: { ...descriptor, mipLevelCount: 1 + mips.length } };
}

const STORAGE_DEFAULT_BYTES = 1 << 20;

/**
 * Runs a vertex or fragment entry once, on the CPU, and gives back what it returns: an object of its outputs by member
 * name (a struct), or the value (one output). `inputs` by the entry's input names (a struct input's members by theirs;
 * builtins by their own: `vertex_index`, `position`); `resources` by the module's names: a uniform or storage struct as
 * an object of member values (or an ArrayBuffer), a texture as wgslTexture(...). What is not given is zero (a 1x1 zero
 * texture). Throws what the interpreter logs (an unknown name or function) and a run that does not end.
 * @returns {{ out: any, discarded: boolean }}
 */
export function runWgsl(source, entryName, inputs = {}, resources = {}, { steps = 2e6 } = {}) {
  const reflect = wgslReflect(source);
  const found = entriesOf(reflect).find(([, e]) => e.name === entryName);
  assert.ok(found, `the WGSL has an entry ${entryName}`);
  const [stage, entry] = found;
  assert.ok(stage !== 'compute', 'runWgsl runs a vertex or fragment entry');

  const byLocation = {};
  const known = new Set();
  for (const input of entry.inputs) {
    known.add(input.name);
    if (inputs[input.name] !== undefined) byLocation[String(input.location)] = inputs[input.name];
  }
  for (const name of Object.keys(inputs)) assert.ok(known.has(name), `${entryName} has an input ${name}`);

  const declared = [...reflect.uniforms, ...reflect.storage, ...reflect.textures, ...reflect.samplers];
  for (const name of Object.keys(resources)) assert.ok(declared.some((v) => v.name === name), `the WGSL declares ${name}`);
  const groups = {};
  for (const v of declared) {
    const value = resources[v.name];
    let binding;
    if (reflect.samplers.includes(v)) binding = { sampler: value ?? {} };
    else if (reflect.textures.includes(v)) binding = textureBinding(v, value);
    else binding = { uniform: packed(v.type, value, reflect.storage.includes(v) ? STORAGE_DEFAULT_BYTES : 0) };
    (groups[v.group] ??= {})[v.binding] = binding;
  }

  const logged = [];
  const error = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const debug = new WgslDebug(source);
    const started = stage === 'vertex' ? debug.debugVertex(entryName, byLocation, groups) : debug.debugFragment(entryName, byLocation, groups);
    assert.ok(started, `${entryName} starts`);
    let n = 0;
    while (debug.stepNext(true)) assert.ok(++n < steps, `${entryName} ends within ${steps} steps`);
    assert.deepEqual(logged, [], `${entryName} runs with no error`);
    return { out: debug.getReturnValue(), discarded: debug.discarded };
  } finally {
    console.error = error;
  }
}

/** A u32's bits as the f32 a float attribute carries them in (a tint's word). */
export function floatBits(word) {
  return new Float32Array(new Uint32Array([word >>> 0]).buffer)[0];
}
