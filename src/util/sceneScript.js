// Scene module URL + worker class bind.
// The page and every worker import() the scene file; the browser loads the entity graph it imports.
// Optional per-class scriptUrl: a class whose file the scene's graph does not reach.

// Webpack turns import() into a stub that only knows bundled module ids.
export const nativeImport = new Function('specifier', 'return import(specifier)');

/** The export of an inline scene script's worker module (inlineWorkerModule) that holds the classes it declares. */
export const INLINE_CLASSES_EXPORT = '__weedInlineClasses';

/**
 * An inline scene script (a page's <script> that declares the scene, found by inferInlineSceneScript) as the module a
 * worker imports from a blob of it (N-657): the script's own text, then one export with the classes the workers need,
 * each read where the script declared it. A name the script does not declare is left out. The script's page-only
 * start (`new GameEngine()`, `loadScene`) meets a GameEngine that does nothing: a worker has none.
 * @param {string} text the script's text, classic or module
 * @param {string[]} names the classes the workers need from it (sceneClassesWithoutScript)
 * @returns {string}
 */
export function inlineWorkerModule(text, names) {
  const reads = names.map((name) => `  try { classes.${name} = ${name}; } catch {}`);
  return [
    'const WEED = { ...globalThis.WEED, GameEngine: class GameEngine { async loadScene() { return false; } destroy() {} } };',
    text,
    `export const ${INLINE_CLASSES_EXPORT} = (() => {`,
    '  const classes = {};',
    ...reads,
    '  return classes;',
    '})();',
    '',
  ].join('\n');
}

export function toAbsoluteScriptUrl(path, origin = '') {
  if (!path) return path;
  if (path.startsWith('blob:')) return path;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  if (path.startsWith('/')) return origin ? `${origin}${path}` : path;
  try {
    return new URL(path, origin || 'http://localhost').href;
  } catch {
    return path;
  }
}

export function isSceneClass(value, SceneBase) {
  return (
    typeof value === 'function' &&
    value.prototype &&
    (value === SceneBase || value.prototype instanceof SceneBase)
  );
}

/**
 * DX-GUARDS C10: exports that extend a class named Scene which is not this engine's: the scene file imported the
 * engine from another URL than the page, so it holds a second copy of it.
 * @returns {string[]} their names
 */
export function foreignSceneExports(ns, SceneBase) {
  if (!SceneBase || !ns || typeof ns !== 'object') return [];
  const out = [];
  for (const value of Object.values(ns)) {
    if (typeof value !== 'function' || !value.prototype || isSceneClass(value, SceneBase)) continue;
    for (let p = Object.getPrototypeOf(value); p && p !== Function.prototype; p = Object.getPrototypeOf(p)) {
      if (p.name === 'Scene') {
        out.push(value.name || '(anonymous)');
        break;
      }
    }
  }
  return out;
}

function foreignSceneError(names) {
  const one = names.length === 1;
  return new Error(
    `WeedJS: the scene module exports ${names.join(', ')}, which extend${one ? 's' : ''} a Scene from another copy of ` +
      'the engine: the scene file imports the engine from a different URL than the page does. Import it from the ' +
      'same URL, or take the names from WEED (const { Scene, GameObject } = WEED), as docs/guide/FIRST_GAME.md does.',
  );
}

/**
 * Pick the Scene export from a module namespace.
 * @param {string} [exportName]
 */
export function pickSceneClass(ns, exportName, SceneBase) {
  if (!ns || typeof ns !== 'object') {
    throw new TypeError('pickSceneClass: module namespace required');
  }
  if (exportName) {
    const named = ns[exportName];
    if (typeof named !== 'function') {
      throw new Error(`Scene export "${exportName}" not found`);
    }
    if (SceneBase && !isSceneClass(named, SceneBase) && foreignSceneExports({ named }, SceneBase).length) {
      throw foreignSceneError([named.name || exportName]);
    }
    return named;
  }
  if (SceneBase && ns.default && isSceneClass(ns.default, SceneBase)) {
    return ns.default;
  }
  const scenes = Object.values(ns).filter((value) =>
    SceneBase ? isSceneClass(value, SceneBase) : typeof value === 'function',
  );
  const unique = SceneBase
    ? scenes
    : scenes.filter((value) => typeof value === 'function' && /Scene$/.test(value.name || ''));
  const list = SceneBase ? scenes : unique.length ? unique : scenes;
  if (list.length === 1) return list[0];
  if (list.length === 0) {
    const foreign = foreignSceneExports(ns, SceneBase);
    if (foreign.length) throw foreignSceneError(foreign);
    throw new Error('Scene module has no Scene export');
  }
  const names = list.map((value) => value.name || '(anonymous)').join(', ');
  throw new Error(`Scene module exports multiple Scene classes (${names}); pass { export: 'Name' }`);
}

const fileName = (url) => url.split(/[?#]/)[0].split('/').pop().replace(/\.m?js$/i, '');

/**
 * GameEngine's `scenes` as entries, each with a name: the one it was given, or its class's or its file's. A room's pages say
 * which scene they load by it (networkPage.js), so no two are the same.
 * @param {(string | Function | { name?: string, url?: string, export?: string, class?: Function, load?: () => Promise<Function> | Function })[]} scenes
 * @returns {{ name: string, url?: string, export?: string, class?: Function, load?: () => Promise<Function> | Function }[]}
 */
export function sceneEntries(scenes) {
  const shape = "GameEngine scenes: a list of the game's scenes, each its class, its module's URL, or { name, url }";
  if (!Array.isArray(scenes)) throw new TypeError(shape);
  const names = new Set();
  return scenes.map((scene, i) => {
    const entry = typeof scene === 'string' ? { url: scene } : typeof scene === 'function' ? { class: scene } : { ...scene };
    if (typeof entry.url !== 'string' && typeof entry.class !== 'function' && typeof entry.load !== 'function') {
      throw new TypeError(`${shape}, { name, class } or { name, load }; scenes[${i}] is none of them`);
    }
    entry.name ??= entry.class?.name || (entry.url ? fileName(entry.url) : '');
    if (typeof entry.name !== 'string' || entry.name === '') throw new TypeError(`GameEngine scenes[${i}] has no name: { name: 'Battle', … }`);
    if (names.has(entry.name)) throw new Error(`GameEngine scenes: two are called ${entry.name}. Give each a name of its own: { name, url }`);
    names.add(entry.name);
    return entry;
  });
}

/** The entry of `entries` (sceneEntries) that a scene is, by its class or by its module's URL; null for one that is not there. */
export function sceneEntryOf(entries, SceneClass, scriptUrl, origin = '') {
  const byClass = entries.find((entry) => entry.class === SceneClass);
  if (byClass || !scriptUrl) return byClass ?? null;
  const ofThatModule = entries.filter((entry) => entry.url && toAbsoluteScriptUrl(entry.url, origin) === scriptUrl);
  return ofThatModule.find((entry) => entry.export === SceneClass.name) ?? ofThatModule[0] ?? null;
}

/**
 * Hang entity / parent / SharedResource classes on globalRef.
 * Scene module export is the Scene class only — Bunny lives on static.entities.
 */
export function bindSceneGraph(SceneClass, globalRef, GameObject, SharedResource) {
  const seen = new Set();
  function expose(C) {
    if (!C || typeof C !== 'function' || seen.has(C)) return;
    if (C === GameObject || C === SharedResource) return;
    seen.add(C);
    if (C.name) globalRef[C.name] = C;
    const parent = Object.getPrototypeOf(C);
    if (
      parent &&
      parent !== GameObject &&
      parent !== SharedResource &&
      parent !== Function.prototype
    ) {
      expose(parent);
    }
  }
  const entities = SceneClass.entities || [];
  for (let i = 0; i < entities.length; i++) {
    expose(entities[i][0]);
  }
  const resources = SceneClass.sharedResources || [];
  for (let i = 0; i < resources.length; i++) {
    expose(resources[i][0]);
  }
  // DX-CUSTOMWORKER: the custom worker classes, so entity code reaches WeatherWorker.send in every worker (a bundle's
  // imports read these globals) and the host finds its class by name. CustomWorker itself, at the top of the walk, is
  // put back on the global it already is.
  const customWorkers = Array.isArray(SceneClass.customWorkers) ? SceneClass.customWorkers : [];
  for (let i = 0; i < customWorkers.length; i++) {
    const row = customWorkers[i];
    expose(Array.isArray(row) ? row[0] : null);
  }
  return seen;
}

export function missingWorkerEntityClasses(registeredClasses, globalRef) {
  const missing = [];
  for (let i = 0; i < (registeredClasses || []).length; i++) {
    const rec = registeredClasses[i];
    if (rec.engineProvided) continue;
    if (!globalRef[rec.name]) missing.push(rec.name);
  }
  return missing;
}

export function collectSceneWorkerScriptUrls(registeredClasses, origin = '') {
  // Module workers import() this list as entries. Auto-registered parents
  // (count 0) first poisons cyclic ESM (Lootable → Drop → MySoldier → Person).
  // Pooled types first; parent scripts load later as cache hits onto self.
  const ordered = (registeredClasses || []).slice().sort((a, b) => {
    const ac = a.count > 0 ? 1 : 0;
    const bc = b.count > 0 ? 1 : 0;
    return bc - ac;
  });
  return [
    ...new Set(
      ordered
        .map((r) => r.scriptPath)
        .filter((path) => path !== null && path !== undefined)
        .map((path) => toAbsoluteScriptUrl(path, origin)),
    ),
  ];
}

function collectSharedResourceScriptUrls(regs, origin = '') {
  return [
    ...new Set(
      (regs || [])
        .map((r) => r.scriptUrl)
        .filter((url) => url)
        .map((url) => toAbsoluteScriptUrl(url, origin)),
    ),
  ];
}

/**
 * Scene URL first. Leftover per-class scriptUrl only when set (blob / not in graph).
 */
export function collectWorkerScriptsToLoad(scene, origin = '') {
  const sceneUrl = scene.sceneScriptUrl
    ? toAbsoluteScriptUrl(scene.sceneScriptUrl, origin)
    : null;
  if (sceneUrl) {
    const extras = [];
    const classes = scene.registeredClasses || [];
    for (let i = 0; i < classes.length; i++) {
      const path = classes[i].scriptPath;
      if (!path) continue;
      const abs = toAbsoluteScriptUrl(path, origin);
      if (abs !== sceneUrl) extras.push(abs);
    }
    const regs = scene.sharedResourceRegs || [];
    for (let i = 0; i < regs.length; i++) {
      if (!regs[i].scriptUrl) continue;
      const abs = toAbsoluteScriptUrl(regs[i].scriptUrl, origin);
      if (abs !== sceneUrl) extras.push(abs);
    }
    return [...new Set([...extras, sceneUrl])];
  }
  return [
    ...collectSceneWorkerScriptUrls(scene.registeredClasses, origin),
    ...collectSharedResourceScriptUrls(scene.sharedResourceRegs, origin),
  ];
}

/**
 * SST-1: the scripts a worker starts at its 'boot', before the shared buffers exist: collectWorkerScriptsToLoad's list,
 * the SharedResources' script URLs read from the scene's declaration (createSharedBuffers parses it later). The same
 * list 'init' carries; a script only init names is loaded there.
 */
export function bootScriptsToLoad(scene, origin = '') {
  const regs = scene.sharedResourceRegs || (scene.constructor?.sharedResources || []).map((row) => ({
    scriptUrl: Array.isArray(row) && typeof row[0] === 'function' ? row[0].scriptUrl || null : null,
  }));
  return collectWorkerScriptsToLoad(
    { sceneScriptUrl: scene.sceneScriptUrl, registeredClasses: scene.registeredClasses, sharedResourceRegs: regs },
    origin,
  );
}

function classDeclarationRe(className) {
  return new RegExp(`(?:export\\s+(?:default\\s+)?class|class)\\s+${className}\\b`);
}

function isCandidateModuleUrl(url, origin) {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('blob:')) return true;
  if (!/\.m?js(\?|#|$)/i.test(url)) return false;
  if (origin && (url.startsWith('http://') || url.startsWith('https://')) && !url.startsWith(origin)) {
    return false;
  }
  return true;
}

/**
 * Find the file that declared SceneClass by scanning already-loaded JS.
 * @param {Function} SceneClass
 * @param {{ fetch?: typeof fetch, getEntries?: () => { name: string }[], origin?: string }} [opts]
 */
export async function inferSceneScriptUrl(SceneClass, opts = {}) {
  const name = SceneClass && SceneClass.name;
  if (!name) return null;
  const fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) return null;

  const urls = pageScriptUrls(opts);
  const re = classDeclarationRe(name);
  const matches = [];
  for (let i = 0; i < urls.length; i++) {
    const text = await fetchTextOrNull(fetchFn, urls[i]);
    if (text !== null && re.test(text)) matches.push(urls[i]);
  }
  return pickDeclaringUrl(name, matches);
}

/**
 * The scene's entity and shared resource classes with no scriptUrl: the ones a worker cannot load by a file of their
 * own. None: the workers need no inline scene script (they never need the scene class itself).
 * @param {Function} SceneClass
 * @returns {Function[]}
 */
export function sceneClassesWithoutScript(SceneClass) {
  const classes = [];
  for (const rows of [SceneClass.entities, SceneClass.sharedResources, SceneClass.customWorkers]) {
    if (!Array.isArray(rows)) continue;
    for (let i = 0; i < rows.length; i++) {
      const C = Array.isArray(rows[i]) ? rows[i][0] : null;
      if (typeof C === 'function' && C.name && !C.scriptUrl && !classes.includes(C)) classes.push(C);
    }
  }
  return classes;
}

/** The same-origin scripts the page has loaded (resource timing), each once. */
function pageScriptUrls(opts) {
  const origin = opts.origin ?? (typeof location !== 'undefined' ? location.origin : '');
  const getEntries =
    opts.getEntries ||
    (() =>
      typeof performance !== 'undefined' && performance.getEntriesByType
        ? performance.getEntriesByType('resource')
        : []);
  const urls = [];
  const seen = new Set();
  const entries = getEntries() || [];
  for (let i = 0; i < entries.length; i++) {
    const url = entries[i] && entries[i].name;
    if (!isCandidateModuleUrl(url, origin) || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

async function fetchTextOrNull(fetchFn, url) {
  try {
    const response = await fetchFn(url);
    return response && response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

/** The one file that declares the class, or the one among several whose name contains the class's name. */
function pickDeclaringUrl(name, matches) {
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const lower = name.toLowerCase();
    const preferred = matches.filter((url) => url.toLowerCase().includes(lower));
    if (preferred.length === 1) return preferred[0];
  }
  return null;
}

function isJsInlineScript(script) {
  if (!script || script.src) return false;
  const type = (script.type || '').trim().toLowerCase();
  return !type || type === 'text/javascript' || type === 'application/javascript' || type === 'module';
}

function inlineScriptMode(script) {
  const type = (script.type || '').trim().toLowerCase();
  return type === 'module' ? 'module' : 'classic';
}

export function isInlineScriptUrl(url) {
  return typeof url === 'string' && url.startsWith('inline://weed/');
}

/**
 * Find an inline <script> that declares SceneClass (and usually its entities).
 * Used for single-file/no-build DX: workers can't import inline code by URL, so
 * the page sends its text (inlineWorkerModule) and each worker imports a blob of it.
 * @param {Function} SceneClass
 * @param {{ document?: Document }} [opts]
 * @returns {{ url: string, text: string, mode: 'classic'|'module' }|null}
 */
export function inferInlineSceneScript(SceneClass, opts = {}) {
  const name = SceneClass && SceneClass.name;
  if (!name) return null;
  const doc = opts.document || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  const re = classDeclarationRe(name);
  const scripts = Array.from(doc.querySelectorAll('script:not([src])'));
  const matches = [];
  for (let i = 0; i < scripts.length; i++) {
    const script = scripts[i];
    if (!isJsInlineScript(script)) continue;
    const text = script.textContent || '';
    if (re.test(text)) {
      matches.push({ script, text, mode: inlineScriptMode(script) });
    }
  }
  if (matches.length === 0) return null;

  // Prefer the script that also mentions known entity class names; otherwise first match.
  const entities = Array.isArray(SceneClass.entities) ? SceneClass.entities : [];
  const entityNames = entities
    .map((row) => Array.isArray(row) && typeof row[0] === 'function' ? row[0].name : null)
    .filter(Boolean);
  let picked = matches[0];
  if (matches.length > 1 && entityNames.length > 0) {
    let bestScore = -1;
    for (const m of matches) {
      let score = 0;
      for (const en of entityNames) if (classDeclarationRe(en).test(m.text)) score++;
      if (score > bestScore) { bestScore = score; picked = m; }
    }
  }

  const id = `${name}-${Math.random().toString(36).slice(2, 10)}`;
  return {
    url: `inline://weed/${id}.js`,
    text: picked.text,
    mode: picked.mode,
  };
}

export function ensureResourceTimingBuffer() {
  if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
    performance.setResourceTimingBufferSize(10000);
  }
}
