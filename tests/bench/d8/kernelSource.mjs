// A kernel (tests/bench/*.mjs) made fit for a bundler that writes it out of its folder, for kernelThroughBuild.mjs.
//
// Its own files keep their URL as a literal, and an import() of the engine goes to the registry module that
// kernelEntry() writes, which imports those modules statically: an import() would make a bundler cut the engine's
// modules into more chunks than the product has. The engine's own files (src/) are never touched.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const slashes = (p) => p.split(path.sep).join('/');

/** The source of one of a kernel's files under tests/, as the bundlers get it. */
export function kernelSource(source, file) {
  return source
    .split('import.meta.url').join(JSON.stringify(pathToFileURL(file).href))
    .split('import.meta.dirname').join(JSON.stringify(slashes(path.dirname(file))))
    .replace(/([^\w.$*]|^)import\(/gm, (_, before) => `${before}globalThis.__kernelImport(`);
}

/** The same as a webpack loader. */
export default function kernelSourceLoader(source) {
  return kernelSource(source, this.resourcePath);
}

/** The engine modules (absolute paths) a kernel and its helpers reach with import(): loadWorker('x.js'), '…/src/y.js'. */
export function dynamicEngineModules(kernelFile, root) {
  const found = new Set();
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file) || !fs.existsSync(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
    const statics = [...source.matchAll(/\bfrom\s+'(\.[^']+)'/g)].map((m) => path.resolve(path.dirname(file), m[1]));
    for (const dep of statics) if (dep.startsWith(path.join(root, 'tests') + path.sep)) visit(dep);
    for (const m of source.matchAll(/\bloadWorker\(\s*'(\w+\.js)'/g)) found.add(path.join(root, 'src', 'workers', m[1]));
    if (!/\bimport\(/.test(source)) return;
    for (const m of source.replace(/\bfrom\s+'[^']+'/g, '').matchAll(/'(?:[./]*\/)?(src\/[\w./-]+\.js)'/g)) found.add(path.join(root, m[1]));
  };
  visit(kernelFile);
  return [...found];
}

/**
 * Writes the kernel's bundler entry (and its registry module) into `dir`.
 * @returns {string} the entry's path
 */
export function kernelEntry(kernelFile, name, dir, root) {
  const modules = dynamicEngineModules(kernelFile, root).map(slashes);
  const registry = path.join(dir, `${name}.registry.js`);
  fs.writeFileSync(registry, [
    ...modules.map((m, i) => `import * as m${i} from ${JSON.stringify(m)};`),
    `const modules = { ${modules.map((m, i) => `${JSON.stringify(m.slice(slashes(root).length + 1))}: m${i}`).join(', ')} };`,
    'globalThis.__kernelImport = async (specifier) => {',
    "  const wanted = String(specifier).replaceAll(String.fromCharCode(92), '/');",
    '  const key = Object.keys(modules).find((m) => wanted.endsWith(m));',
    '  if (!key) throw new Error(`kernelThroughBuild: no static import for ${wanted}`);',
    '  return modules[key];',
    '};',
    '',
  ].join('\n'));
  const entry = path.join(dir, `${name}.entry.js`);
  fs.writeFileSync(entry, `import ${JSON.stringify('./' + path.basename(registry))};\nimport ${JSON.stringify(slashes(kernelFile))};\n`);
  return entry;
}
