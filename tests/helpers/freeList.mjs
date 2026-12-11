// A free list's pop and push whatever its links' width, for tests that run both: the engine's callers know theirs
// (popEntity, popU16, popFl4).
import { popFl4, popIndicesFl4, popIndicesU16, popU16, pushFl4, pushU16 } from '../../src/util/atomicFreeList.js';

export function popFreeIndex(top, links, startIndex = 0) {
  if (links.BYTES_PER_ELEMENT === 4) return popFl4(top, links, startIndex);
  return popU16(top, links, startIndex);
}

export function popFreeIndices(top, links, maxToPop, outArray, outOffset = 0, startIndex = 0) {
  if (links.BYTES_PER_ELEMENT === 4) {
    return popIndicesFl4(top, links, maxToPop, outArray, outOffset, startIndex);
  }
  return popIndicesU16(top, links, maxToPop, outArray, outOffset, startIndex);
}

export function pushFreeIndex(top, links, index, startIndex = 0) {
  if (links.BYTES_PER_ELEMENT === 4) pushFl4(top, links, index, startIndex);
  else pushU16(top, links, index, startIndex);
}
