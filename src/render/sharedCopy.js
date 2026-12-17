// W30: Pixi's copies out of the render-queue memory by WebAssembly memory.copy into a private memory.
//
// A batch uploads from arrays of its own, not from the shared rows (E-123: uploading from the shared memory made the
// other workers slower), so every frame Pixi copies the rows pre-render (or its own pack) wrote into them.
// TypedArray.set from a view of a shared memory copies word by word; WebAssembly's memory.copy between two memories
// (multi-memory: Chrome 120, Firefox 125) is the engine's memmove: 15 MB in 1.25 ms against 1.99 ms in Chrome 155.
// The batch's arrays then live in a private (unshared) WebAssembly.Memory, whose buffer is an ordinary ArrayBuffer
// that WebGL and WebGPU upload as before; it is made at its full size and never grown, so its views stay valid.
// Without multi-memory there is no arena and the batches keep their arrays and TypedArray.set.
// E-676: `differs` compares an arena range with a shared one (16 bytes a step), so a copy whose source has not changed
// since the last one (the opaque pass's rows under a still camera) is neither made nor uploaded.
//
// The module, written in WebAssembly's text format (C has no syntax for a second memory) and assembled with binaryen's
// wasm-as (--enable-multimemory --enable-simd --enable-threads --enable-bulk-memory):
//   (module
//     (import "env" "src" (memory $src 1 65536 shared))
//     (import "env" "dst" (memory $dst 1 65536))
//     (func (export "copy") (param $d i32) (param $s i32) (param $len i32)
//       (memory.copy $dst $src (local.get $d) (local.get $s) (local.get $len)))
//     ;; The first byte, a multiple of 16 below `len` (of 4 in its last 16 bytes), at which the arena at $d and the shared
//     ;; memory at $s differ; `len` where none does.
//     (func (export "differs") (param $d i32) (param $s i32) (param $len i32) (result i32)
//       (local $i i32) (local $end i32)
//       (local.set $end (i32.and (local.get $len) (i32.const -16)))
//       (block $tail
//         (loop $l
//           (br_if $tail (i32.ge_u (local.get $i) (local.get $end)))
//           (if (v128.any_true (v128.xor (v128.load $dst (i32.add (local.get $d) (local.get $i)))
//                                        (v128.load $src (i32.add (local.get $s) (local.get $i)))))
//             (then (return (local.get $i))))
//           (local.set $i (i32.add (local.get $i) (i32.const 16)))
//           (br $l)))
//       (block $done
//         (loop $t
//           (br_if $done (i32.ge_u (local.get $i) (local.get $len)))
//           (if (i32.ne (i32.load $dst (i32.add (local.get $d) (local.get $i)))
//                       (i32.load $src (i32.add (local.get $s) (local.get $i))))
//             (then (return (local.get $i))))
//           (local.set $i (i32.add (local.get $i) (i32.const 4)))
//           (br $t)))
//       (local.get $len)))
const COPY_MODULE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version 1
  0x01, 0x0e, 0x02, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x00, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x01, 0x7f, // types: (i32 x3) -> (), -> i32
  0x02, 0x1d, 0x02, // imports, 2
  0x03, 0x65, 0x6e, 0x76, 0x03, 0x73, 0x72, 0x63, 0x02, 0x03, 0x01, 0x80, 0x80, 0x04, // env.src: memory 1..65536, shared
  0x03, 0x65, 0x6e, 0x76, 0x03, 0x64, 0x73, 0x74, 0x02, 0x01, 0x01, 0x80, 0x80, 0x04, // env.dst: memory 1..65536
  0x03, 0x03, 0x02, 0x00, 0x01, // two functions, of types 0 and 1
  0x07, 0x12, 0x02, 0x04, 0x63, 0x6f, 0x70, 0x79, 0x00, 0x00, // export "copy"
  0x07, 0x64, 0x69, 0x66, 0x66, 0x65, 0x72, 0x73, 0x00, 0x01, // export "differs"
  0x0a, 0x7f, 0x02, // code, 2 bodies
  0x0c, 0x00, 0x20, 0x00, 0x20, 0x01, 0x20, 0x02, 0xfc, 0x0a, 0x01, 0x00, 0x0b, // copy: memory.copy 1 0
  0x70, 0x01, 0x02, 0x7f, // differs: two i32 locals
  0x20, 0x02, 0x41, 0x70, 0x71, 0x21, 0x04, // $end = $len & -16
  0x02, 0x40, 0x03, 0x40, 0x20, 0x03, 0x20, 0x04, 0x4f, 0x0d, 0x01, // block, loop, br_if 1 ($i >= $end)
  0x20, 0x00, 0x20, 0x03, 0x6a, 0xfd, 0x00, 0x44, 0x01, 0x00, // v128.load memory 1 at $d + $i
  0x20, 0x01, 0x20, 0x03, 0x6a, 0xfd, 0x00, 0x04, 0x00, // v128.load memory 0 at $s + $i
  0xfd, 0x51, 0xfd, 0x53, 0x04, 0x40, 0x20, 0x03, 0x0f, 0x0b, // v128.xor, v128.any_true, if: return $i
  0x20, 0x03, 0x41, 0x10, 0x6a, 0x21, 0x03, 0x0c, 0x00, 0x0b, 0x00, 0x0b, // $i += 16, br 0, end loop, unreachable, end
  0x02, 0x40, 0x03, 0x40, 0x20, 0x03, 0x20, 0x02, 0x4f, 0x0d, 0x01, // block, loop, br_if 1 ($i >= $len)
  0x20, 0x00, 0x20, 0x03, 0x6a, 0x28, 0x42, 0x01, 0x00, // i32.load memory 1 at $d + $i
  0x20, 0x01, 0x20, 0x03, 0x6a, 0x28, 0x02, 0x00, 0x47, // i32.load memory 0 at $s + $i, i32.ne
  0x04, 0x40, 0x20, 0x03, 0x0f, 0x0b, // if: return $i
  0x20, 0x03, 0x41, 0x04, 0x6a, 0x21, 0x03, 0x0c, 0x00, 0x0b, 0x00, 0x0b, // $i += 4, br 0, end loop, unreachable, end
  0x20, 0x02, 0x0b, // $len
]);

/** The compiled copy module, or false where the engine has no multi-memory (compiled once per worker). */
let copyModule = null;

function compiledCopyModule() {
  if (copyModule === null) {
    try {
      copyModule = new WebAssembly.Module(COPY_MODULE);
    } catch {
      copyModule = false;
    }
  }
  return copyModule;
}

/**
 * A private WebAssembly.Memory of at least `bytes`, never grown, with a bump allocator, and the copy into it from
 * `shared` (a shared WebAssembly.Memory). null without multi-memory, without `shared`, or when the memory cannot be
 * made: the caller keeps plain arrays.
 * @param {WebAssembly.Memory | null} shared
 * @param {number} bytes
 * @returns {null | { memory: WebAssembly.Memory, buffer: ArrayBuffer, source: SharedArrayBuffer,
 *   copy: (dstByte: number, srcByte: number, bytes: number) => void,
 *   differs: (dstByte: number, srcByte: number, bytes: number) => number, f32: (length: number) => Float32Array | null }}
 */
export function createPrivateArena(shared, bytes) {
  const module = compiledCopyModule();
  if (!module || !shared || !(bytes > 0)) return null;
  const pages = Math.ceil(bytes / 65536) + 1;
  let memory;
  let exports;
  try {
    memory = new WebAssembly.Memory({ initial: pages, maximum: pages });
    exports = new WebAssembly.Instance(module, { env: { src: shared, dst: memory } }).exports;
  } catch {
    return null;
  }
  const buffer = memory.buffer;
  let top = 0;
  return {
    memory,
    buffer,
    source: shared.buffer,
    copy: exports.copy,
    /** E-676: the first byte (a multiple of 16; of 4 in the last 16) at which the arena at dstByte and the shared memory
     * at srcByte differ over `bytes`; `bytes` where they are the same. */
    differs: exports.differs,
    /** A Float32Array of `length` in the arena (16-byte aligned), or null when it is full. */
    f32(length) {
      const at = (top + 15) & ~15;
      if (at + length * 4 > buffer.byteLength) return null;
      top = at + length * 4;
      return new Float32Array(buffer, at, length);
    },
  };
}
