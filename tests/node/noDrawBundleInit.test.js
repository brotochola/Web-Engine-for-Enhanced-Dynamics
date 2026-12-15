import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { NO_DRAW_BUNDLE_INIT, NO_DRAW_SOURCE } from '../bench/noDrawSource.mjs';

/** A context with Node's Blob and a WebGL2 prototype, after the page's init script ran in it. */
function page() {
  const drawn = [];
  const ctx = vm.createContext({ Blob, drawn });
  vm.runInContext('globalThis.WebGL2RenderingContext = class { drawArrays() { drawn.push(1); } };', ctx);
  vm.runInContext(NO_DRAW_BUNDLE_INIT, ctx);
  return { ctx, drawn };
}

test('noDraw bundle init: a JavaScript Blob of strings ends with the no-draw block, and that worker draws nothing', async () => {
  const { ctx, drawn } = page();
  // The bundle's worker source ends in a line comment: the block still runs after it.
  const blob = vm.runInContext('new Blob(["globalThis.ready = 1; //# sourceURL=x"], { type: "application/javascript" })', ctx);
  const code = await blob.text();
  assert.ok(code.endsWith(`${NO_DRAW_SOURCE}\n`));
  vm.runInContext(code, ctx);
  vm.runInContext('new WebGL2RenderingContext().drawArrays()', ctx);
  assert.equal(drawn.length, 0);
});

test('noDraw bundle init: bytes, other types and instanceof are untouched', async () => {
  const { ctx } = page();
  const bytes = vm.runInContext('new Blob([new Uint8Array([1, 2, 3])], { type: "application/javascript" })', ctx);
  assert.equal(bytes.size, 3);
  const css = vm.runInContext('new Blob(["a{}"], { type: "text/css" })', ctx);
  assert.equal(await css.text(), 'a{}');
  assert.equal(vm.runInContext('new Blob(["x"]) instanceof Blob', ctx), true);
});
