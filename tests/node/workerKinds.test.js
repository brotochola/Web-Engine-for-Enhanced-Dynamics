// The tools name a thread by the file its worker starts from (tests/bench/workerKinds.mjs): a worker they do not know is
// read as another one, and nothing says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { KIND_OF_ENTRY, kindOfUrls } from '../bench/workerKinds.mjs';
import { repoRoot } from '../bench/revWorktree.mjs';

test('every worker the engine starts has a kind', () => {
  // A worker starts from src/workers/<name>.js (sceneWorkerBootstrap.js, assetWorkerClient.js). The base class starts none, and
  // the service worker is the page's, not a scene's.
  const entries = fs.readdirSync(path.join(repoRoot, 'src/workers')).filter((f) => /Worker(Host)?\.js$/.test(f) && !/^(abstract|isolationService)Worker/.test(f));
  assert.ok(entries.length >= 9, `only ${entries.join(' ')} found: are they somewhere else now?`);
  for (const file of [...entries.map((f) => `/src/workers/${f}`), '/src/box2d/physicsWorker.js']) assert.ok(KIND_OF_ENTRY[file], file);
});

test('the entry file says the kind, not a helper of src/workers', () => {
  assert.equal(kindOfUrls(['/src/workers/nearestSearch.js', '/src/workers/abstractWorker.js', '/src/workers/spatialWorker.js']), 'spatial');
  assert.equal(kindOfUrls(['/src/workers/lightingWorkerBind.js', '/src/workers/lightingWorker.js']), 'lighting');
  assert.equal(kindOfUrls(['/src/workers/lightingWorkerBind.js', '/src/core/scene.js']), null);
});
