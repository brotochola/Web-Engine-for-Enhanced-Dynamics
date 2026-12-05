import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindSceneGraph,
  inferClassicSceneClassUrls,
  inferSceneScriptUrl,
  isSceneClass,
  missingWorkerEntityClasses,
  pickSceneClass,
  sceneClassesWithoutScript,
} from '../../src/util/sceneScript.js';

class Scene {}
class GameObject {}
class SharedResource {}

class House extends GameObject {}
class Lootable extends GameObject {}
class Person extends Lootable {}
class MySoldier extends Person {}
class WorldGrid extends SharedResource {}

class PredatorScene extends Scene {
  static entities = [[House, 10], [MySoldier, 5]];
  static sharedResources = [[WorldGrid, { n: Int32Array }]];
}

class TownScene extends Scene {}
class DungeonScene extends Scene {}

test('pickSceneClass: named export', () => {
  const ns = { PredatorScene, extra: 1 };
  assert.equal(pickSceneClass(ns, 'PredatorScene', Scene), PredatorScene);
});

test('pickSceneClass: default Scene', () => {
  const ns = { default: PredatorScene };
  assert.equal(pickSceneClass(ns, undefined, Scene), PredatorScene);
});

test('pickSceneClass: unique Scene export', () => {
  const ns = { PredatorScene, helper: () => {} };
  assert.equal(pickSceneClass(ns, undefined, Scene), PredatorScene);
});

test('pickSceneClass: ambiguous throw', () => {
  assert.throws(
    () => pickSceneClass({ TownScene, DungeonScene }, undefined, Scene),
    /multiple Scene classes/,
  );
});

test('pickSceneClass: missing named export', () => {
  assert.throws(
    () => pickSceneClass({ PredatorScene }, 'Nope', Scene),
    /not found/,
  );
});

test('isSceneClass', () => {
  assert.equal(isSceneClass(PredatorScene, Scene), true);
  assert.equal(isSceneClass(House, Scene), false);
});

test('bindSceneGraph exposes child, parent, SharedResource', () => {
  const globalRef = {};
  bindSceneGraph(PredatorScene, globalRef, GameObject, SharedResource);
  assert.equal(globalRef.House, House);
  assert.equal(globalRef.MySoldier, MySoldier);
  assert.equal(globalRef.Person, Person);
  assert.equal(globalRef.Lootable, Lootable);
  assert.equal(globalRef.WorldGrid, WorldGrid);
  assert.equal(globalRef.GameObject, undefined);
});

test('missingWorkerEntityClasses skips engineProvided', () => {
  const missing = missingWorkerEntityClasses(
    [
      { name: 'House' },
      { name: 'Flash', engineProvided: true },
      { name: 'Ghost' },
    ],
    { House },
  );
  assert.deepEqual(missing, ['Ghost']);
});

test('inferSceneScriptUrl: unique class declaration', async () => {
  const files = {
    'http://127.0.0.1/other.js': 'export class Other {}',
    'http://127.0.0.1/predatorScene.js': 'export class PredatorScene extends Scene {}',
  };
  const url = await inferSceneScriptUrl(PredatorScene, {
    origin: 'http://127.0.0.1',
    getEntries: () => Object.keys(files).map((name) => ({ name })),
    fetch: async (href) => ({
      ok: true,
      text: async () => files[href],
    }),
  });
  assert.equal(url, 'http://127.0.0.1/predatorScene.js');
});

function pageWith(files) {
  const fetched = [];
  return {
    fetched,
    opts: {
      origin: 'http://127.0.0.1',
      getEntries: () => Object.keys(files).map((name) => ({ name })),
      fetch: async (href) => {
        fetched.push(href);
        return { ok: href in files, text: async () => files[href] };
      },
    },
  };
}

test('inferClassicSceneClassUrls: a classic scene gets its entities\' files, each page script fetched once', async () => {
  class Ball extends GameObject {}
  class Wall extends GameObject {}
  class Grid extends SharedResource {}
  class ClassicScene extends Scene {
    static entities = [[Ball, 10], [Wall, 2], [Ball, 5]];
    static sharedResources = [[Grid]];
  }
  const page = pageWith({
    'http://127.0.0.1/entities.js': 'class Ball extends WEED.GameObject {}\nclass Wall extends WEED.GameObject {}',
    'http://127.0.0.1/grid.js': 'class Grid extends WEED.SharedResource {}',
    'http://127.0.0.1/scene.js': '(function () {\n  class ClassicScene extends WEED.Scene {}\n})();',
  });
  await inferClassicSceneClassUrls(ClassicScene, 'http://127.0.0.1/scene.js', page.opts);
  assert.equal(Ball.scriptUrl, 'http://127.0.0.1/entities.js');
  assert.equal(Wall.scriptUrl, 'http://127.0.0.1/entities.js');
  assert.equal(Grid.scriptUrl, 'http://127.0.0.1/grid.js');
  // The scene file once to read it, then every page script once (not once a class).
  assert.equal(page.fetched.length, 4);
});

test('inferClassicSceneClassUrls: an ES module scene fetches no page script (its imports bring the entities)', async () => {
  class Bug extends GameObject {}
  class ModuleScene extends Scene {
    static entities = [[Bug, 10]];
  }
  const page = pageWith({
    'http://127.0.0.1/bug.js': 'export class Bug extends GameObject {}',
    'http://127.0.0.1/scene.js': "import { Bug } from './bug.js';\nexport class ModuleScene extends Scene {}",
  });
  await inferClassicSceneClassUrls(ModuleScene, 'http://127.0.0.1/scene.js', page.opts);
  assert.equal(Bug.scriptUrl, undefined);
  assert.deepEqual(page.fetched, ['http://127.0.0.1/scene.js']);
});

test('sceneClassesWithoutScript: the entity and shared resource classes a worker cannot load by a file', () => {
  class Ball extends GameObject {}
  class Floor extends GameObject {
    static scriptUrl = 'blob:x';
  }
  class Grid extends SharedResource {}
  class InlineScene extends Scene {
    static entities = [[Ball, 10], [Floor, 1], [Ball, 2]];
    static sharedResources = [[Grid]];
  }
  assert.deepEqual(sceneClassesWithoutScript(InlineScene), [Ball, Grid]);
  class AllFiled extends Scene {
    static entities = [[Floor, 1]];
  }
  assert.deepEqual(sceneClassesWithoutScript(AllFiled), []);
});
