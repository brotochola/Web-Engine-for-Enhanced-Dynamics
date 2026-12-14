// node:path for the kernel page (kernelFrame.html): POSIX paths, the server's root as '/'. The kernels only join and
// resolve paths under the repo, which the page reads over HTTP.
const normalizeParts = (p) => {
  const out = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out;
};
export const sep = '/';
export const delimiter = ':';
export function isAbsolute(p) {
  return String(p).startsWith('/');
}
export function normalize(p) {
  return (isAbsolute(p) ? '/' : '') + normalizeParts(String(p)).join('/');
}
export function join(...parts) {
  return normalize(parts.filter((x) => x !== '').join('/'));
}
export function resolve(...parts) {
  let acc = '/';
  for (const p of parts) acc = isAbsolute(p) ? String(p) : `${acc}/${p}`;
  return '/' + normalizeParts(acc).join('/');
}
export function dirname(p) {
  const parts = normalizeParts(String(p));
  parts.pop();
  return (isAbsolute(p) ? '/' : '') + parts.join('/') || '.';
}
export function basename(p, ext) {
  const name = normalizeParts(String(p)).pop() || '';
  return ext && name.endsWith(ext) ? name.slice(0, -ext.length) : name;
}
export function extname(p) {
  const name = basename(p);
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i) : '';
}
export function relative(from, to) {
  const a = normalizeParts(resolve(from));
  const b = normalizeParts(resolve(to));
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}
const path = { sep, delimiter, isAbsolute, normalize, join, resolve, dirname, basename, extname, relative };
path.posix = path;
export const posix = path;
export default path;
