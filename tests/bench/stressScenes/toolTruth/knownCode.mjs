// Functions whose machine code is known beforehand: what d8's summary (tests/bench/d8/asmD8.mjs) must say of each.

const N = 1000;
const doubles = new Float64Array(N).fill(1.5);
const integers = new Int32Array(N).fill(3);

/** Arithmetic on a typed array: no call and no object; the loop's counter has its overflow check. */
function onlyAdds(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * 0.5;
  return s > 10 ? 1 : 0; // a number past 31 bits would go out in a box
}

/** Called once, with a long loop: V8 compiles it from inside the loop, while it runs, and never whole. */
function loopsOnce(n) {
  let s = 0;
  for (let i = 0; i < n; i++) s = (s + i * 3) | 0;
  return s;
}

/** Integers added: the counter's check, and one of the sum at least. */
function checksOverflow(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s = s + a[i];
  return s;
}

/** Past 460 bytes of bytecode: TurboFan inlines it nowhere. */
function neverInlined(a, i) {
  let x = a[i] | 0;
  x = (x * 31 + 7) ^ (x >> 3); x = (x * 31 + 7) ^ (x >> 5); x = (x * 31 + 7) ^ (x >> 7); x = (x * 31 + 7) ^ (x >> 9);
  x = (x * 33 + 5) ^ (x >> 3); x = (x * 33 + 5) ^ (x >> 5); x = (x * 33 + 5) ^ (x >> 7); x = (x * 33 + 5) ^ (x >> 9);
  x = (x * 35 + 3) ^ (x >> 3); x = (x * 35 + 3) ^ (x >> 5); x = (x * 35 + 3) ^ (x >> 7); x = (x * 35 + 3) ^ (x >> 9);
  x = (x * 37 + 1) ^ (x >> 3); x = (x * 37 + 1) ^ (x >> 5); x = (x * 37 + 1) ^ (x >> 7); x = (x * 37 + 1) ^ (x >> 9);
  x = (x * 39 + 9) ^ (x >> 3); x = (x * 39 + 9) ^ (x >> 5); x = (x * 39 + 9) ^ (x >> 7); x = (x * 39 + 9) ^ (x >> 9);
  x = (x * 41 + 8) ^ (x >> 3); x = (x * 41 + 8) ^ (x >> 5); x = (x * 41 + 8) ^ (x >> 7); x = (x * 41 + 8) ^ (x >> 9);
  x = (x * 43 + 6) ^ (x >> 3); x = (x * 43 + 6) ^ (x >> 5); x = (x * 43 + 6) ^ (x >> 7); x = (x * 43 + 6) ^ (x >> 9);
  return x & 0xffff;
}

/** One JS call a turn of its loop, to neverInlined. */
function callsInLoop(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s ^= neverInlined(a, i);
  return s;
}

/** One property of eight shapes: `far`, read through the megamorphic cache in the loop. */
function readsManyShapes(list) {
  let s = 0;
  for (let i = 0; i < list.length; i++) s ^= list[i].far;
  return s;
}

const kept = new Array(N).fill(null);
/** One object of two fields a turn of its loop, which outlives the call: 20 bytes in Chrome (a header of 12, 4 a field). */
function allocatesInLoop(n) {
  for (let i = 0; i < n; i++) kept[i] = { at: i, next: null };
}

const names = new Map([['one', 1], ['two', 2], ['three', 3], ['four', 4]]);
const asked = Array.from({ length: N }, (_, i) => ['one', 'two', 'three', 'four'][i & 3]);
/** A Map asked by a string: V8's own search of the table, called in the loop. */
function asksMap(list) {
  let s = 0;
  for (let i = 0; i < list.length; i++) s ^= names.get(list[i]);
  return s;
}

const shapes = Array.from({ length: N }, (_, i) => {
  const o = {};
  for (let k = 0; k < (i & 7); k++) o[`p${k}`] = k;
  o.far = i;
  return o;
});

let sink = loopsOnce(3e8);
for (let k = 0; k < 20000; k++) {
  sink ^= onlyAdds(doubles) ^ checksOverflow(integers) ^ callsInLoop(integers) ^ readsManyShapes(shapes) ^ asksMap(asked);
  allocatesInLoop(N);
}
console.log(sink);
