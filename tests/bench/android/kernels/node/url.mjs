// node:url for the kernel page: a module's URL is http://host/tests/bench/x.mjs, its "file path" /tests/bench/x.mjs.
export function fileURLToPath(u) {
  return decodeURIComponent(new URL(String(u)).pathname);
}
export function pathToFileURL(p) {
  return new URL(String(p), location.origin);
}
const URLClass = globalThis.URL;
export { URLClass as URL };
export default { fileURLToPath, pathToFileURL, URL: URLClass };
