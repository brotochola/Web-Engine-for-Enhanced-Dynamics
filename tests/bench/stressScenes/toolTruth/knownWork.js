// Work whose cost is known before a tool looks at it (toolTruthScene.js, toolTruthCheck.mjs). Each function does one thing, in
// the amount its comment says; a tool that says otherwise is wrong.

/** Turns of a loop between two looks at the clock: a few µs. */
const TURNS = 3000;

/**
 * 0.5 ms, before all the rest of a frame. The workers wake together, and on a machine of 4 cores V8's own thread, which looks at
 * what each one runs, comes late to it: it tells short what runs first, by a tenth of a ms or two on average.
 */
export function wakes() {
  const end = performance.now() + 0.5;
  let x = 1;
  do {
    for (let k = 0; k < TURNS; k++) x = (Math.imul(x, 48271) + k) | 0;
  } while (performance.now() < end);
  return x;
}

let lastSpin = null;
/** 2 ms of arithmetic, after one object literal: the one allocating bytecode of a hot function here. */
export function spinsTwoMs() {
  lastSpin = { by: 48271 };
  const end = performance.now() + 2;
  let x = 1;
  do {
    for (let k = 0; k < TURNS; k++) x = (Math.imul(x, 48271) + k) | 0;
  } while (performance.now() < end);
  return x + lastSpin.by;
}

/** 1 ms on the line of the first loop and 0.5 ms on the line of the second. */
export function spinsOnTwoLines() {
  let x = 1;
  const first = performance.now() + 1;
  do { for (let k = 0; k < TURNS; k++) x = (Math.imul(x, 48271) + k) | 0; } while (performance.now() < first);
  const second = performance.now() + 0.5;
  do { for (let k = 0; k < TURNS; k++) x = (Math.imul(x, 48271) + k) | 0; } while (performance.now() < second);
  return x;
}

/** 2 ms of arithmetic, called while the scene warms up and never in the window. */
export function spinsAtBoot() {
  const end = performance.now() + 2;
  let x = 1;
  do {
    for (let k = 0; k < TURNS; k++) x = (Math.imul(x, 69621) + k) | 0;
  } while (performance.now() < end);
  return x;
}

export const OBJECTS = 2000;
const kept = new Array(256).fill(null);
/** OBJECTS objects of four small integers: 28 bytes each in Chrome (a header of 12, 4 a field). */
export function makesObjects() {
  for (let i = 0; i < OBJECTS; i++) kept[i & 255] = { a: i, b: 1, c: 2, d: 3 };
}

export const DOUBLES = 1000;
const boxes = new Array(256).fill(null);
/** DOUBLES doubles written to an array of anything: a heap number each, 12 bytes in Chrome (a header of 4, the value). */
export function boxesDoubles(from) {
  for (let i = 0; i < DOUBLES; i++) boxes[i & 255] = from + i + 0.5;
}

/** Longer than TurboFan inlines (460 bytes of bytecode). Nothing in it matters but its length. */
function tooBigToInline(v) {
  let x = v | 0;
  x = (x ^ (x << 3)) + 11 | 0; x = (x ^ (x >> 5)) + 13 | 0; x = (x ^ (x << 7)) + 17 | 0; x = (x ^ (x >> 9)) + 19 | 0;
  x = (x ^ (x << 2)) + 23 | 0; x = (x ^ (x >> 4)) + 29 | 0; x = (x ^ (x << 6)) + 31 | 0; x = (x ^ (x >> 8)) + 37 | 0;
  x = (x ^ (x << 3)) + 41 | 0; x = (x ^ (x >> 5)) + 43 | 0; x = (x ^ (x << 7)) + 47 | 0; x = (x ^ (x >> 9)) + 53 | 0;
  x = (x ^ (x << 2)) + 59 | 0; x = (x ^ (x >> 4)) + 61 | 0; x = (x ^ (x << 6)) + 67 | 0; x = (x ^ (x >> 8)) + 71 | 0;
  x = (x ^ (x << 3)) + 73 | 0; x = (x ^ (x >> 5)) + 79 | 0; x = (x ^ (x << 7)) + 83 | 0; x = (x ^ (x >> 9)) + 89 | 0;
  x = (x ^ (x << 2)) + 97 | 0; x = (x ^ (x >> 4)) + 101 | 0; x = (x ^ (x << 6)) + 103 | 0; x = (x ^ (x >> 8)) + 107 | 0;
  x = (x ^ (x << 3)) + 109 | 0; x = (x ^ (x >> 5)) + 113 | 0; x = (x ^ (x << 7)) + 127 | 0; x = (x ^ (x >> 9)) + 131 | 0;
  x = (x ^ (x << 2)) + 137 | 0; x = (x ^ (x >> 4)) + 139 | 0; x = (x ^ (x << 6)) + 149 | 0; x = (x ^ (x >> 8)) + 151 | 0;
  x = (x ^ (x << 3)) + 157 | 0; x = (x ^ (x >> 5)) + 163 | 0; x = (x ^ (x << 7)) + 167 | 0; x = (x ^ (x >> 9)) + 173 | 0;
  return x;
}

/** Short enough to go into whoever calls it. */
function smallEnough(x) {
  return (x ^ (x << 1)) + 1 | 0;
}

const CALLS = 20000;
/** CALLS calls of a function TurboFan inlines and CALLS of one it does not. */
export function callsBoth() {
  let x = 1;
  for (let i = 0; i < CALLS; i++) {
    x = smallEnough(x);
    x = tooBigToInline(x + i);
  }
  return x;
}

const boxed = (v) => v < -(2 ** 30) || v >= 2 ** 30;
/** How many of callsBoth's numbers are past 31 bits: V8 puts each in a box, a heap number, to cross the call it does not inline. */
export function boxedAtTheCall() {
  let x = 1;
  let given = 0;
  let returned = 0;
  for (let i = 0; i < CALLS; i++) {
    x = smallEnough(x) + i;
    if (boxed(x)) given++;
    x = tooBigToInline(x);
    if (boxed(x)) returned++;
  }
  return { given, returned };
}

const SHAPES = [{ x: 1 }, { a: 1, x: 2 }, { b: 1, x: 3 }, { c: 1, x: 4 }, { d: 1, x: 5 }, { e: 1, x: 6 }, { f: 1, x: 7 }, { g: 1, x: 8 }];
/** Reads x from objects of eight shapes, on one line: V8 knows four shapes a read at most, and calls the rest megamorphic. */
export function readsAnyShape() {
  let sum = 0;
  for (let i = 0; i < 800; i++) {
    const o = SHAPES[i & 7];
    sum += o.x;
  }
  return sum;
}

/** Calls `add` with integers until V8 has compiled it for them, then once with a half: one deopt, in `add`. */
export function warms(add) {
  let sum = 0;
  for (let i = 0; i < 4000; i++) sum = (sum + add(i, 1)) | 0;
  return sum;
}
