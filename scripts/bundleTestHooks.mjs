/**
 * Node module hooks: remap every src/ URL a test or a test helper imports to the loaded bundle namespace.
 * Never falls through to src/ for them. A tool under scripts/ that a test drives (the ESLint plugin of a lint test)
 * imports src/ as it is, and so do the src/ modules it loaded: it is not the engine under test, and bundleTestScan.mjs
 * does not walk scripts/ (an import of a name the bundle does not export failed the run there).
 * Requires WEED_TEST_BUNDLE.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadUmdBundle } from './bundleTestLoad.mjs';

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

function repoSrcRoot() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', 'src');
}

function repoScriptsRoot() {
  return path.dirname(fileURLToPath(import.meta.url));
}

function isUnderDir(fileUrl, dir) {
  if (!fileUrl || !fileUrl.startsWith('file:')) return false;
  try {
    const rel = path.relative(dir, fileURLToPath(fileUrl));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function isUnderSrc(fileUrl) {
  return isUnderDir(fileUrl, repoSrcRoot());
}

function bundleHref() {
  const bundlePath = process.env.WEED_TEST_BUNDLE;
  if (!bundlePath) {
    throw new Error('WEED_TEST_BUNDLE is required when bundle test hooks are registered');
  }
  return pathToFileURL(path.resolve(bundlePath)).href;
}

function umdSource(bundlePath) {
  const WEED = loadUmdBundle(bundlePath);
  const keys = Object.keys(WEED).filter((k) => IDENT_RE.test(k));
  const loaderHref = pathToFileURL(fileURLToPath(new URL('./bundleTestLoad.mjs', import.meta.url))).href;
  const lines = [
    `import { loadUmdBundle } from ${JSON.stringify(loaderHref)};`,
    `const WEED = loadUmdBundle(${JSON.stringify(bundlePath)});`,
    ...keys.map((k) => `export const ${k} = WEED[${JSON.stringify(k)}];`),
    `export default WEED;`,
    '',
  ];
  return lines.join('\n');
}

function esmSource(href) {
  return `export * from ${JSON.stringify(href)};\nexport { default } from ${JSON.stringify(href)};\n`;
}

let cachedSource;

function virtualSource() {
  if (cachedSource) return cachedSource;
  const bundlePath = path.resolve(process.env.WEED_TEST_BUNDLE);
  const isEsm = process.env.WEED_TEST_BUNDLE_FORMAT === 'esm';
  cachedSource = isEsm ? esmSource(bundleHref()) : umdSource(bundlePath);
  return cachedSource;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'weed-bundle:ns') {
    return { url: 'weed-bundle:ns', shortCircuit: true };
  }
  const resolved = await nextResolve(specifier, context);
  const parent = context.parentURL;
  // A tool under scripts/, or a src/ module one of them loaded: src/ as it is.
  if (isUnderDir(parent, repoScriptsRoot()) || isUnderSrc(parent)) return resolved;
  if (resolved.url && isUnderSrc(resolved.url)) {
    return { url: 'weed-bundle:ns', shortCircuit: true };
  }
  return resolved;
}

export async function load(url, context, nextLoad) {
  if (url === 'weed-bundle:ns') {
    return {
      format: 'module',
      shortCircuit: true,
      source: virtualSource(),
    };
  }
  return nextLoad(url, context);
}
