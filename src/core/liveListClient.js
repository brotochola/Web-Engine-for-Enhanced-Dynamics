// E-726: the scan of the living in WebAssembly (wasm/liveList.c), for the threads that make their lists again every frame
// somebody is born or dies: the logic workers, the spatial workers and pre-render. Their lists' ids are in their slice of
// the engine block's liveList region (liveListLayout.js), which is in the memory of the columns the kernel reads. The
// other threads, and a list with no room left in the slice, keep the JavaScript of src/util/liveList.js.
import { loadWasmKernel } from '../util/wasmKernel.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { liveListSlice, offsetsByte } from './liveListLayout.js';
import { useLivingKernel, useLivingRoom } from './livingList.js';

const EXPORTS = ['live_list_u16', 'live_list_u32'];

/**
 * This thread's lists go in its slice from now on. Before bindLivingLists: a list takes its room when it is first made.
 * @param {WebAssembly.Memory | null} memory the engine block's memory
 * @param {{ liveListByte: number, liveList: import('./liveListLayout.js').LiveListSpec } | null} collect its layout
 * @param {number} slice liveListLayout.js logicSlice, spatialSlice or preRenderSlice
 */
export function bindLivingRoom(memory, collect, slice) {
  if (!memory || !collect || !(collect.liveListByte > 0)) return;
  const { from, to } = liveListSlice(collect.liveListByte, collect.liveList, slice);
  useLivingRoom(memory.buffer, from, to);
}

/** Loads the kernel on the block's memory and hands it to this thread's lists. */
export async function loadLivingKernel(memory, collect) {
  if (!memory || !collect || !(collect.liveListByte > 0)) return;
  useLivingKernel(livingKernelOf(await loadWasmKernel('liveList', engineWasmUrl, memory, EXPORTS), memory, collect.liveListByte));
}

/** The kernel on an instance's exports in `memory`, its table in the region at byte `at`. */
export function livingKernelOf(k, memory, at) {
  return { buffer: memory.buffer, narrow: k.live_list_u16, wide: k.live_list_u32, offsets: offsetsByte(at) };
}
