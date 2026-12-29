// Pre-render's walk for the entities gone since the frame it holds (logicCapture.js dropGoneEntities) leaves the same bytes
// from wasm/captureMarks.c's drop_gone, sixteen entities a step, as one by one in JavaScript: slots dead, despawned, born
// again, born for the first time (their life's low bit), in steps all alive, all dead and mixed, and a rest under sixteen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropGoneEntities } from '../../src/util/logicCapture.js';
import { loadDropGoneKernel } from '../../src/util/captureMarksClient.js';
import { mulberry32 } from '../bench/benchMath.js';

test('the gone entities of a held frame are the same by the kernel as one by one', async () => {
  const memory = new WebAssembly.Memory({ initial: 4, maximum: 4, shared: true });
  const kernel = await loadDropGoneKernel(memory);
  const rng = mulberry32(7);
  for (let round = 0; round < 60; round++) {
    const n = 1 + ((rng() * 700) | 0);
    const at = 1024 * (1 + (round % 3));
    const active = new Uint8Array(memory.buffer, at + (round % 5), n);
    const liveActive = new Uint8Array(memory.buffer, 32768 + (round % 7), n);
    const life = new Int32Array(memory.buffer, 65536 + 4 * (round % 3), n);
    const liveLife = new Int32Array(memory.buffer, 131072, n);
    for (let i = 0; i < n; i++) {
      const calm = ((i >> 5) + round) % 3; // stretches alive in full, dead in full, and mixed
      active[i] = calm === 0 ? 1 : calm === 1 ? 0 : rng() < 0.6 ? 1 : 0;
      liveActive[i] = calm === 0 && round % 2 ? 1 : rng() < 0.8 ? 1 : 0;
      life[i] = ((rng() * 5) | 0) - 2;
      const kind = rng();
      liveLife[i] = calm === 0 && round % 2 ? life[i] : kind < 0.7 ? life[i] : kind < 0.85 ? life[i] ^ 1 : life[i] + 2;
    }
    const outside = new Uint8Array(memory.buffer).slice(at + (round % 5) + n, at + (round % 5) + n + 32);
    const expected = active.slice();
    dropGoneEntities({ active: expected, life }, liveActive, liveLife);
    dropGoneEntities({ active, life }, liveActive, liveLife, kernel);
    assert.deepEqual(active.slice(), expected, `round ${round}, ${n} entities`);
    assert.deepEqual(new Uint8Array(memory.buffer).slice(at + (round % 5) + n, at + (round % 5) + n + 32), outside, 'nothing past the last');
  }
});
