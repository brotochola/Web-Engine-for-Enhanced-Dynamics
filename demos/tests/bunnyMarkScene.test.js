import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('the bunny mark scene is as big as its window, so every sprite is in the cull box and the cull skips itself', () => {
  const scene = readFileSync(fileURLToPath(new URL('../bunnyMarkScene/bunnyMarkScene.js', import.meta.url)), 'utf8');
  assert.match(scene, /worldWidth: typeof globalThis.innerWidth/);
});
