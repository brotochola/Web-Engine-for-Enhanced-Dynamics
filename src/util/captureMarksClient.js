// E-697: logic's capture by marks in WebAssembly (wasm/captureMarks.c, sixteen entities a block in SIMD), on the memory
// the capture's slots and Transform's columns share (the engine block). logicCapture.js imports nothing of the engine's,
// so its kernel is loaded here and handed to it (bindCaptureKernel).

import { loadWasmKernel } from './wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';

const EXPORTS = ['capture_marked_span'];
const PRE_RENDER_EXPORTS = ['drop_gone'];

/**
 * capture_marked_span on `memory`, or null with no memory.
 * @param {WebAssembly.Memory | null} memory
 * @param {URL | string} [url] the module (engine.wasm; a test may pass the kernel's own build)
 * @returns {Promise<Function | null>}
 */
export async function loadCaptureMarksKernel(memory, url = engineWasmUrl) {
  if (!memory) return null;
  const k = await loadWasmKernel('captureMarks', url, memory, EXPORTS);
  return k[EXPORTS[0]];
}

/**
 * drop_gone on `memory`: pre-render's walk of the frame it holds for the entities gone since (logicCapture.js
 * dropGoneEntities).
 * @param {WebAssembly.Memory} memory
 * @param {URL | string} [url] the module (engine.wasm; a test may pass the kernel's own build)
 * @returns {Promise<Function>}
 */
export async function loadDropGoneKernel(memory, url = engineWasmUrl) {
  const k = await loadWasmKernel('captureMarks', url, memory, PRE_RENDER_EXPORTS);
  return k[PRE_RENDER_EXPORTS[0]];
}
