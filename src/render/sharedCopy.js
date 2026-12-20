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
// N-719 item 2: `expand12` gives each instance of a batch's row stream its piece root's 12 bytes of G-buffer words, which
// pre-render's keyed pack writes once a drawn root (gbufWord.js expandGbufWordsByRoot is the same in JS).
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
//       (local.get $len))
//     ;; out ($dst at $d): n instances' 12 bytes each; their row words ($dst at $r, row | layer << 24); the words ($src at $w):
//     ;; 12 bytes a drawn root, in draw order. A root's instances follow each other, the first of layer 0.
//     (func (export "expand12") (param $d i32) (param $r i32) (param $n i32) (param $w i32)
//       (local $end i32) (local $e i32) (local $len i32)
//       (local $v v128) (local $v0 v128) (local $v1 v128) (local $v2 v128)
//       (local.set $end (i32.add (local.get $r) (i32.shl (local.get $n) (i32.const 2))))
//       (block $done
//         (loop $runs
//           (br_if $done (i32.ge_u (local.get $r) (local.get $end)))
//           ;; the run: the instances after the first whose layer is not 0
//           (local.set $e (i32.add (local.get $r) (i32.const 4)))
//           (block $runEnd
//             (loop $scan
//               (br_if $runEnd (i32.ge_u (local.get $e) (local.get $end)))
//               (br_if $runEnd (i32.lt_u (i32.load $dst (local.get $e)) (i32.const 16777216)))
//               (local.set $e (i32.add (local.get $e) (i32.const 4)))
//               (br $scan)))
//           (local.set $len (i32.shr_u (i32.sub (local.get $e) (local.get $r)) (i32.const 2)))
//           (local.set $r (local.get $e))
//           (local.set $v (v128.load32_lane $src offset=8 2 (local.get $w) (v128.load64_zero $src (local.get $w))))
//           (local.set $w (i32.add (local.get $w) (i32.const 12)))
//           (if (i32.ge_u (local.get $len) (i32.const 4))
//             (then
//               (local.set $v0 (i8x16.shuffle 0 1 2 3 4 5 6 7 8 9 10 11 0 1 2 3 (local.get $v) (local.get $v)))
//               (local.set $v1 (i8x16.shuffle 4 5 6 7 8 9 10 11 0 1 2 3 4 5 6 7 (local.get $v) (local.get $v)))
//               (local.set $v2 (i8x16.shuffle 8 9 10 11 0 1 2 3 4 5 6 7 8 9 10 11 (local.get $v) (local.get $v)))
//               (loop $quads
//                 (v128.store $dst align=4 (local.get $d) (local.get $v0))
//                 (v128.store $dst offset=16 align=4 (local.get $d) (local.get $v1))
//                 (v128.store $dst offset=32 align=4 (local.get $d) (local.get $v2))
//                 (local.set $d (i32.add (local.get $d) (i32.const 48)))
//                 (local.set $len (i32.sub (local.get $len) (i32.const 4)))
//                 (br_if $quads (i32.ge_u (local.get $len) (i32.const 4))))))
//           (block $restEnd
//             (loop $rest
//               (br_if $restEnd (i32.eqz (local.get $len)))
//               (v128.store64_lane $dst 0 (local.get $d) (local.get $v))
//               (v128.store32_lane $dst offset=8 2 (local.get $d) (local.get $v))
//               (local.set $d (i32.add (local.get $d) (i32.const 12)))
//               (local.set $len (i32.sub (local.get $len) (i32.const 1)))
//               (br $rest)))
//           (br $runs)))))
const COPY_MODULE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic, version 1
  0x01, 0x15, 0x03, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x00, 0x60, 0x03, 0x7f, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x00, // types: (i32 x3) -> (), (i32 x3) -> i32, (i32 x4) -> ()
  0x02, 0x1d, 0x02, 0x03, 0x65, 0x6e, 0x76, 0x03, 0x73, 0x72, 0x63, 0x02, 0x03, 0x01, 0x80, 0x80, 0x04, 0x03, 0x65, 0x6e, 0x76, 0x03, 0x64, 0x73, 0x74, 0x02, 0x01, 0x01, 0x80, 0x80, 0x04, // imports: env.src (memory 1..65536, shared), env.dst (memory 1..65536)
  0x03, 0x04, 0x03, 0x00, 0x01, 0x02, // three functions, of types 0, 1 and 2
  0x07, 0x1d, 0x03, 0x04, 0x63, 0x6f, 0x70, 0x79, 0x00, 0x00, 0x07, 0x64, 0x69, 0x66, 0x66, 0x65, 0x72, 0x73, 0x00, 0x01, 0x08, 0x65, 0x78, 0x70, 0x61, 0x6e, 0x64, 0x31, 0x32, 0x00, 0x02, // exports "copy", "differs", "expand12"
  0x0a, 0xa4, 0x03, 0x03, // code, 3 bodies
  0x0c, 0x00, 0x20, 0x00, 0x20, 0x01, 0x20, 0x02, 0xfc, 0x0a, 0x01, 0x00, 0x0b, // copy: memory.copy 1 0
  0x70, 0x01, 0x02, 0x7f, 0x20, 0x02, 0x41, 0x70, 0x71, 0x21, 0x04, 0x02, 0x40, 0x03, 0x40, 0x20, // differs (see the text above)
  0x03, 0x20, 0x04, 0x4f, 0x0d, 0x01, 0x20, 0x00, 0x20, 0x03, 0x6a, 0xfd, 0x00, 0x44, 0x01, 0x00,
  0x20, 0x01, 0x20, 0x03, 0x6a, 0xfd, 0x00, 0x04, 0x00, 0xfd, 0x51, 0xfd, 0x53, 0x04, 0x40, 0x20,
  0x03, 0x0f, 0x0b, 0x20, 0x03, 0x41, 0x10, 0x6a, 0x21, 0x03, 0x0c, 0x00, 0x0b, 0x00, 0x0b, 0x02,
  0x40, 0x03, 0x40, 0x20, 0x03, 0x20, 0x02, 0x4f, 0x0d, 0x01, 0x20, 0x00, 0x20, 0x03, 0x6a, 0x28,
  0x42, 0x01, 0x00, 0x20, 0x01, 0x20, 0x03, 0x6a, 0x28, 0x02, 0x00, 0x47, 0x04, 0x40, 0x20, 0x03,
  0x0f, 0x0b, 0x20, 0x03, 0x41, 0x04, 0x6a, 0x21, 0x03, 0x0c, 0x00, 0x0b, 0x00, 0x0b, 0x20, 0x02,
  0x0b,
  0xa3, 0x02, 0x02, 0x03, 0x7f, 0x04, 0x7b, 0x20, 0x01, 0x20, 0x02, 0x41, 0x02, 0x74, 0x6a, 0x21, // expand12 (see the text above)
  0x04, 0x02, 0x40, 0x03, 0x40, 0x20, 0x01, 0x20, 0x04, 0x4f, 0x0d, 0x01, 0x20, 0x01, 0x41, 0x04,
  0x6a, 0x21, 0x05, 0x02, 0x40, 0x03, 0x40, 0x20, 0x05, 0x20, 0x04, 0x4f, 0x0d, 0x01, 0x20, 0x05,
  0x28, 0x42, 0x01, 0x00, 0x41, 0x80, 0x80, 0x80, 0x08, 0x49, 0x0d, 0x01, 0x20, 0x05, 0x41, 0x04,
  0x6a, 0x21, 0x05, 0x0c, 0x00, 0x0b, 0x00, 0x0b, 0x20, 0x05, 0x20, 0x01, 0x6b, 0x41, 0x02, 0x76,
  0x21, 0x06, 0x20, 0x05, 0x21, 0x01, 0x20, 0x03, 0x20, 0x03, 0xfd, 0x5d, 0x03, 0x00, 0xfd, 0x56,
  0x02, 0x08, 0x02, 0x21, 0x07, 0x20, 0x03, 0x41, 0x0c, 0x6a, 0x21, 0x03, 0x20, 0x06, 0x41, 0x04,
  0x4f, 0x04, 0x40, 0x20, 0x07, 0x20, 0x07, 0xfd, 0x0d, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
  0x07, 0x08, 0x09, 0x0a, 0x0b, 0x00, 0x01, 0x02, 0x03, 0x21, 0x08, 0x20, 0x07, 0x20, 0x07, 0xfd,
  0x0d, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
  0x07, 0x21, 0x09, 0x20, 0x07, 0x20, 0x07, 0xfd, 0x0d, 0x08, 0x09, 0x0a, 0x0b, 0x00, 0x01, 0x02,
  0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x21, 0x0a, 0x03, 0x40, 0x20, 0x00, 0x20,
  0x08, 0xfd, 0x0b, 0x42, 0x01, 0x00, 0x20, 0x00, 0x20, 0x09, 0xfd, 0x0b, 0x42, 0x01, 0x10, 0x20,
  0x00, 0x20, 0x0a, 0xfd, 0x0b, 0x42, 0x01, 0x20, 0x20, 0x00, 0x41, 0x30, 0x6a, 0x21, 0x00, 0x20,
  0x06, 0x41, 0x04, 0x6b, 0x21, 0x06, 0x20, 0x06, 0x41, 0x04, 0x4f, 0x0d, 0x00, 0x0b, 0x0b, 0x02,
  0x40, 0x03, 0x40, 0x20, 0x06, 0x45, 0x0d, 0x01, 0x20, 0x00, 0x20, 0x07, 0xfd, 0x5b, 0x43, 0x01,
  0x00, 0x00, 0x20, 0x00, 0x20, 0x07, 0xfd, 0x5a, 0x42, 0x01, 0x08, 0x02, 0x20, 0x00, 0x41, 0x0c,
  0x6a, 0x21, 0x00, 0x20, 0x06, 0x41, 0x01, 0x6b, 0x21, 0x06, 0x0c, 0x00, 0x0b, 0x00, 0x0b, 0x0c,
  0x00, 0x0b, 0x00, 0x0b, 0x0b,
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
 *   differs: (dstByte: number, srcByte: number, bytes: number) => number,
 *   expand: (dstByte: number, rowsByte: number, n: number, wordsByte: number) => void,
 *   f32: (length: number) => Float32Array | null }}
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
    /** N-719 item 2: n instances' 12 bytes at dstByte (the arena's), each its root's from wordsByte (the shared memory's:
     * 12 bytes a drawn root, in draw order) by the row words at rowsByte (the arena's: a root's first of layer 0). */
    expand: exports.expand12,
    /** A Float32Array of `length` in the arena (16-byte aligned), or null when it is full. */
    f32(length) {
      const at = (top + 15) & ~15;
      if (at + length * 4 > buffer.byteLength) return null;
      top = at + length * 4;
      return new Float32Array(buffer, at, length);
    },
  };
}
