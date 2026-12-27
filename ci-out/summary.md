# CI results

| job | machine | cpu | threads | status | min |
|---|---|---|---|---|---|
| cross-linux-1 | ubuntu24 20261129.29.1 | Intel(R) Xeon(R) 6975P-C | 4 | 1 | 0 |
| cross-linux-2 | ubuntu24 20261129.29.1 | AMD EPYC 7763 64-Core Processor | 4 | 1 | 0 |
| cross-linuxArm-1 | ubuntu24-arm64 20261213.212.1 | Neoverse-N2 | 4 | 1 | 0 |
| cross-linuxArm-2 | ubuntu24-arm64 20261213.212.1 | Neoverse-N2 | 4 | 1 | 0 |
| cross-win-1 | win25-vs2026 20261213.340.1 | AMD EPYC 9V45 96-Core Processor | 4 | 1 | 0 |
| cross-winArm-1 | win11-vs2026-arm64 20261213.244.1 | Cobalt 200 | 4 | 1 | 0 |

## cross-linux-1: tests/bench/ci/painterCrossover.mjs

```
file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
                                                         ^

Error: wasm memory map: region keys has NaN bytes
    at layoutRegions (file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66:58)
    at file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/tests/bench/ci/painterCrossover.mjs:23:18

Node.js v22.16.0
```

## cross-linux-2: tests/bench/ci/painterCrossover.mjs

```
file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
                                                         ^

Error: wasm memory map: region keys has NaN bytes
    at layoutRegions (file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66:58)
    at file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/tests/bench/ci/painterCrossover.mjs:23:18

Node.js v22.16.0
```

## cross-linuxArm-1: tests/bench/ci/painterCrossover.mjs

```
file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
                                                         ^

Error: wasm memory map: region keys has NaN bytes
    at layoutRegions (file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66:58)
    at file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/tests/bench/ci/painterCrossover.mjs:23:18

Node.js v22.16.0
```

## cross-linuxArm-2: tests/bench/ci/painterCrossover.mjs

```
file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
                                                         ^

Error: wasm memory map: region keys has NaN bytes
    at layoutRegions (file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66:58)
    at file:///home/runner/work/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/tests/bench/ci/painterCrossover.mjs:23:18

Node.js v22.16.0
```

## cross-win-1: tests/bench/ci/painterCrossover.mjs

```
file:///D:/a/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
                                                         ^

Error: wasm memory map: region keys has NaN bytes
    at layoutRegions (file:///D:/a/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66:58)
    at file:///D:/a/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/tests/bench/ci/painterCrossover.mjs:23:18

Node.js v22.16.0
```

## cross-winArm-1: tests/bench/ci/painterCrossover.mjs

```
file:///D:/a/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66
    if (!Number.isInteger(r.bytes) || r.bytes < 0) throw new Error(`wasm memory map: region ${r.name} has ${r.bytes} bytes`);
                                                         ^

Error: wasm memory map: region keys has NaN bytes
    at layoutRegions (file:///D:/a/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/src/util/wasmMemoryMap.js:66:58)
    at file:///D:/a/Web-Engine-for-Enhanced-Dynamics/Web-Engine-for-Enhanced-Dynamics/tests/bench/ci/painterCrossover.mjs:23:18

Node.js v22.16.0
```

