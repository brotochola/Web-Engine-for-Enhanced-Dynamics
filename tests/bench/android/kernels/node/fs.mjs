// node:fs for the kernel page: reads come from the dev server (a synchronous request, as the kernels read
// synchronously), writes are kept in memory (window.__kernelWrites) and directories are not needed.
const writes = (globalThis.__kernelWrites ??= new Map());

function fetchSync(p) {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', String(p), false);
  // Bytes through a text response: each char's low byte is the file's byte.
  xhr.overrideMimeType('text/plain; charset=x-user-defined');
  xhr.send();
  if (xhr.status !== 200) {
    const err = new Error(`ENOENT: ${p} (${xhr.status})`);
    err.code = 'ENOENT';
    throw err;
  }
  const text = xhr.responseText;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

export function readFileSync(p, opts) {
  const enc = typeof opts === 'string' ? opts : opts?.encoding;
  if (writes.has(String(p))) {
    const w = writes.get(String(p));
    return enc ? (typeof w === 'string' ? w : new TextDecoder().decode(w)) : w;
  }
  const bytes = fetchSync(p);
  return enc ? new TextDecoder().decode(bytes) : bytes;
}
export function existsSync(p) {
  if (writes.has(String(p))) return true;
  try {
    fetchSync(p);
    return true;
  } catch {
    return false;
  }
}
export function statSync(p) {
  const size = readFileSync(p).length;
  return { size, isFile: () => true, isDirectory: () => false, mtimeMs: 0 };
}
export function writeFileSync(p, data) {
  writes.set(String(p), data);
}
export function copyFileSync(from, to) {
  writes.set(String(to), readFileSync(from));
}
export function mkdirSync() {}
export function readdirSync(p) {
  throw new Error(`readdirSync is not on the kernel page: ${p}`);
}
const fs = { readFileSync, existsSync, statSync, writeFileSync, copyFileSync, mkdirSync, readdirSync };
export default fs;
