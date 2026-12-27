// Garbage whose bytes are known beforehand: what heapSampleNode.mjs must say of each function (toolTruthCheck.mjs --pass node).

const kept = new Array(64).fill(null);
const holder = { value: 'any' };

/** An object of four fields a turn: 56 bytes in Node (a header of three words, a word a field). */
function makesObjects(n) {
  for (let i = 0; i < n; i++) kept[i & 63] = { a: i, b: i, c: i, d: null };
}

/** A double a turn in a field that holds anything: a heap number, 16 bytes in Node. */
function boxesDoubles(n) {
  for (let i = 0; i < n; i++) holder.value = i + 0.5;
}

/** Works as long and makes nothing. */
function makesNothing(n) {
  let s = 0;
  for (let i = 0; i < n; i++) s = (s + i * 3) | 0;
  return s;
}

makesObjects(2_000_000);
boxesDoubles(4_000_000);
console.log(makesNothing(2_000_000), holder.value);
