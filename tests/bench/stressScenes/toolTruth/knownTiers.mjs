// Functions whose compiler is known beforehand: kernelTierAudit.mjs reads this run before any kernel's (it needs
// --allow-natives-syntax, which the audit gives).

function goesInside(a) {
  return (a ^ 5) + 1 | 0;
}

/** Called often: TurboFan compiles it whole, with goesInside in it. */
function calledOften(n) {
  let s = 0;
  for (let i = 0; i < 100; i++) s = goesInside(s + i + n);
  return s;
}

/** Called once, with a long loop: TurboFan compiles nothing of it but the loop, while it runs. */
function calledOnce(n) {
  let s = 0;
  for (let i = 0; i < n; i++) s = (s + i * 3) | 0;
  return s;
}

let sink = 0;
for (let k = 0; k < 30000; k++) sink += calledOften(k);
sink += calledOnce(3e8);

// (func (export "late") (param i32) (result i32) local.get 0)
// (func (export "warm") (param i32) (result i32) (loop (br_if 0 (local.tee 0 (i32.sub (local.get 0) (i32.const 1))))) local.get 0)
const { warm, late } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from([
  0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f, 3, 3, 2, 0, 0, 7, 15, 2, 4, 0x6c, 0x61, 0x74, 0x65, 0, 0,
  4, 0x77, 0x61, 0x72, 0x6d, 0, 1, 10, 23, 2, 4, 0, 0x20, 0, 0x0b,
  16, 0, 3, 0x40, 0x20, 0, 0x41, 1, 0x6b, 0x22, 0, 0x0d, 0, 0x0b, 0x20, 0, 0x0b,
]))).exports;
// TurboFan has compiled warm when the marker comes; late runs for the first time after it: Liftoff.
const isTurboFan = new Function('f', 'return %IsTurboFanFunction(f)');
const start = performance.now();
while (!isTurboFan(warm) && performance.now() - start < 10000) sink += warm(1e6);
console.log('[wasm-kernel] timing starts');
sink += late(1);
console.log(sink);
