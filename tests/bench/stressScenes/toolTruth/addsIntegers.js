// Imported many times, each with its own ?copy=: every copy is a function V8 compiles anew for integers. Given a half, it leaves
// that code once, here.
export function add(a, b) {
  return a + b;
}
