// N-657: every thread imports the game's files as the modules they are (import()), from source or from a bundle. A game
// file does not import the engine: it reads the WEED global, which the page and each worker define before they load it.
// A scene declared in an inline page script reaches the workers as module text (inlineWorkerModule).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { WORKER_WEED } from '../../src/workers/workerWeed.js';
import { loadEntityScripts } from '../../src/util/utils.js';
import { INLINE_CLASSES_EXPORT, bindSceneGraph, inlineWorkerModule } from '../../src/util/sceneScript.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Write `files` ({ name: text }) to a new folder. */
function gameFolder(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-game-'));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return {
    url: (name) => pathToFileURL(path.join(dir, name)).href,
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** Run `load` with a worker's WEED as the global one, as a worker has it when it imports the game's files. */
async function asWorker(load) {
  const saved = globalThis.WEED;
  globalThis.WEED = WORKER_WEED;
  try {
    return await load();
  } finally {
    globalThis.WEED = saved;
  }
}

const importText = (text) => import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);

test('a scene file that reads the global WEED loads in a worker, and its entities with it', async () => {
  const game = gameFolder({
    'dot.mjs': `const { GameObject, SpriteRenderer, Tween, Time } = WEED;
export class Dot extends GameObject {
  static components = [SpriteRenderer];
  tick() { Tween.to(this.index, { alpha: 0 }, 100 * Time.scale); }
}
`,
    'scene.mjs': `import { Dot } from './dot.mjs';
const { Scene } = WEED;
export class OneScene extends Scene {
  static entities = [[Dot, 3]];
  create() { document.title = 'the page only'; }
}
`,
  });
  try {
    const context = {};
    await asWorker(() => loadEntityScripts([game.url('scene.mjs')], context, false));
    assert.equal(Object.getPrototypeOf(context.OneScene), WORKER_WEED.Scene);
    bindSceneGraph(context.OneScene, context, WORKER_WEED.GameObject, WORKER_WEED.SharedResource);
    assert.equal(context.Dot, context.OneScene.entities[0][0]);
    assert.deepEqual(context.Dot.components, [WORKER_WEED.SpriteRenderer]);
  } finally {
    game.remove();
  }
});

test('modules that import each other load: a method reads the other class when it runs', async () => {
  const game = gameFolder({
    'a.mjs': "import { B } from './b.mjs';\nexport class A { static other() { return B.name; } }\n",
    'b.mjs': "import { A } from './a.mjs';\nexport class B { static other() { return A.name; } }\n",
  });
  try {
    const context = {};
    await asWorker(() => loadEntityScripts([game.url('a.mjs'), game.url('b.mjs')], context, false));
    assert.equal(context.A.other(), 'B');
    assert.equal(context.B.other(), 'A');
  } finally {
    game.remove();
  }
});

test('a scene that default-imports a vendor module loads (N-96)', async () => {
  const game = gameFolder({
    'terrain/vendor/simplify2.mjs': 'const simplify = (points) => points.length;\nexport default simplify;\n',
    'terrain/scene.mjs': `import simplify2 from './vendor/simplify2.mjs';
const { Scene } = WEED;
export const POINTS = simplify2([1, 2, 3]);
export class TerrainScene extends Scene {}
`,
  });
  try {
    const context = {};
    await asWorker(() => loadEntityScripts([game.url('terrain/scene.mjs')], context, false));
    assert.equal(context.POINTS, 3);
    assert.equal(Object.getPrototypeOf(context.TerrainScene), WORKER_WEED.Scene);
  } finally {
    game.remove();
  }
});

test('a game file that does not load stops the scene with its URL', async () => {
  const game = gameFolder({ 'broken.mjs': 'export class Broken {\n' });
  try {
    for (const url of [game.url('missing.mjs'), game.url('broken.mjs')]) {
      await assert.rejects(
        asWorker(() => loadEntityScripts([url], {}, false)),
        (error) => error.message.startsWith(`WeedJS: ${url} does not load (Worker): `),
      );
    }
  } finally {
    game.remove();
  }
});

test('an inline classic script becomes a module with the classes the workers need; its boot does nothing there', async () => {
  const text = `const { GameEngine, Scene, GameObject } = WEED;
class Ball extends GameObject {}
function helper() {
  class Nested {}
  return Nested;
}
class MyScene extends Scene {
  static entities = [[Ball, 10]];
}
const game = new GameEngine();
game.loadScene(MyScene).then(() => helper());
`;
  const module = await asWorker(() => importText(inlineWorkerModule(text, ['Ball', 'MyScene', 'Nested'])));
  const classes = module[INLINE_CLASSES_EXPORT];
  assert.deepEqual(Object.keys(classes).sort(), ['Ball', 'MyScene'], 'a class nested in a function is not the script\'s');
  assert.equal(Object.getPrototypeOf(classes.Ball), WORKER_WEED.GameObject);
  assert.equal(classes.MyScene.entities[0][0], classes.Ball);
});

test('an inline script may await at its top level: its classes are there once the import returns', async () => {
  const text = `const { Scene } = WEED;
const config = await Promise.resolve({ worldWidth: 640 });
class LateScene extends Scene {
  static config = config;
}
`;
  const module = await asWorker(() => importText(inlineWorkerModule(text, ['LateScene'])));
  assert.equal(module[INLINE_CLASSES_EXPORT].LateScene.config.worldWidth, 640);
});

test('no demo or guide game file imports the engine: it reads the global WEED (N-657)', () => {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!['node_modules', 'tests', 'assets'].includes(e.name)) walk(f);
      } else if (e.name.endsWith('.js')) {
        files.push(f);
      }
    }
  })(path.join(ROOT, 'demos'));
  files.push(path.join(ROOT, 'docs/guide/first-game/coinRushScene.js'));

  const engineImport = /\b(?:from|import)\s*\(?\s*['"]([^'"]*(?:\/src\/|@weed\.js\/engine|\/dist\/weed)[^'"]*)['"]/;
  const importers = [];
  let checked = 0;
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    if (!/extends\s+(?:WEED\.)?(?:GameObject|Scene|Component|SharedResource)\b/.test(text)) continue;
    checked++;
    const m = engineImport.exec(text);
    if (m) importers.push(`${path.relative(ROOT, f)}: ${m[1]}`);
  }
  assert.ok(checked > 50, `only ${checked} files checked`);
  assert.deepEqual(importers, []);
});
