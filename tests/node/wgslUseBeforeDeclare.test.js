import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findWgslUseBeforeDeclare, prependComputePrelude } from '../../src/render/webgpu/wgslPrelude.js';
import { ComputeLayer } from '../../src/render/webgpu/computeLayer.js';
import { Layer } from '../../src/core/layer.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

const BROKEN_FIRE_PARTICLE = `
@compute @workgroup_size(64)
fn raster_particles(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = i32(gid.x);
  let heat = (f32(p.userData & 0xFFu) / 255.0);
  if (heat <= 0.0) { return; }
  let p = particles[i];
}
`;

test('findWgslUseBeforeDeclare: p.userData before let p (burningBoxes bug)', () => {
  const issues = findWgslUseBeforeDeclare(BROKEN_FIRE_PARTICLE);
  assert.ok(
    issues.some((e) => e.name === 'p'),
    `expected 'p' used before declaration, got ${JSON.stringify(issues)}`,
  );
});

test('findWgslUseBeforeDeclare: params and for-loop var are fine', () => {
  const wgsl = `
fn raster_particles(@builtin(global_invocation_id) gid: vec3<u32>) {
  let p = particles[i32(gid.x)];
  let heat = f32(p.userData & 0xFFu);
  for (var oy = -1; oy <= 1; oy++) {
    let y = p.y + f32(oy);
  }
}
`;
  assert.deepEqual(findWgslUseBeforeDeclare(wgsl), []);
});

test('findWgslUseBeforeDeclare: a number\'s exponent is no name (1e-4 before let e)', () => {
  const wgsl = `
fn f(d: f32) -> f32 {
  let k = max(d, 1e-4) + 2.5e+3 + f32(0x1Fu) + 0x1p-3;
  let e = k * 2.0;
  let p = 3.0;
  return e + p;
}
`;
  assert.deepEqual(findWgslUseBeforeDeclare(wgsl), []);
  // A real use before its let is still found after a number.
  const broken = 'fn g() -> f32 {\n  let k = 1e-4 + e;\n  let e = 2.0;\n  return k + e;\n}\n';
  assert.deepEqual(findWgslUseBeforeDeclare(broken).map((i) => i.name), ['e']);
});

test('ComputeLayer.compile checks use-before-declare before the GPU sees the shader, and names the pass', async () => {
  Layer.reset();
  globalThis.GPUBufferUsage ??= { UNIFORM: 1, COPY_DST: 2, STORAGE: 4 };
  let modules = 0;
  // A device that would take the module: the check must refuse it first (a WebGPU pipeline that fails can lose the tab).
  const device = {
    createBuffer: () => ({ destroy() {} }),
    createShaderModule() {
      modules++;
      return { getCompilationInfo: async () => ({ messages: [] }) };
    },
  };
  const layer = new ComputeLayer({
    device,
    meta: { id: 0, name: 'fire', compute: { passes: [{ entry: 'raster_particles', code: BROKEN_FIRE_PARTICLE }], textures: [] } },
    renderer: {},
    lookSource: {},
  });
  await assert.rejects(() => layer.compile(), /compute pass "raster_particles": 'p' used before declaration \(line \d+\)/);
  assert.equal(modules, 0, 'no shader module made');
  assert.equal(layer._compileError, true);
});

test('engine and bench WGSL: no let/var/const used before declaration in the same fn', () => {
  const files = [];
  for (const rel of ['src', 'tests/bench']) {
    const dir = join(root, rel);
    for (const name of readdirSync(dir, { recursive: true })) {
      if (typeof name === 'string' && name.endsWith('.wgsl')) {
        files.push(join(dir, name));
      }
    }
  }
  assert.ok(files.length > 0, 'no .wgsl files found');
  const failures = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const issues = findWgslUseBeforeDeclare(src);
    if (issues.length) {
      failures.push(`${file}: ${issues.map((e) => `${e.name}@${e.line}`).join(', ')}`);
    }
  }
  assert.equal(failures.length, 0, failures.join('\n'));
});

