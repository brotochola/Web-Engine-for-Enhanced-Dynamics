// node:assert/strict for the kernel page: the checks the kernels make on their results (equal, ok, notEqual, deepEqual).
class AssertionError extends Error {}
const fail = (msg, fallback) => {
  throw msg instanceof Error ? msg : new AssertionError(msg || fallback);
};
const same = (a, b) => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
};
export default function assert(value, msg) {
  if (!value) fail(msg, 'assertion failed');
}
assert.ok = assert;
assert.equal = (a, b, msg) => Object.is(a, b) || fail(msg, `${a} !== ${b}`);
assert.strictEqual = assert.equal;
assert.notEqual = (a, b, msg) => !Object.is(a, b) || fail(msg, `${a} === ${b}`);
assert.notStrictEqual = assert.notEqual;
assert.deepEqual = (a, b, msg) => same(a, b) || fail(msg, 'not deep-equal');
assert.deepStrictEqual = assert.deepEqual;
assert.throws = (fn, _e, msg) => {
  try {
    fn();
  } catch {
    return;
  }
  fail(msg, 'did not throw');
};
assert.AssertionError = AssertionError;
export const { ok, equal, strictEqual, notEqual, deepEqual, deepStrictEqual, throws } = assert;
export { AssertionError };
