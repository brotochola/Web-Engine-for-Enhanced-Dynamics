#!/usr/bin/env node
/**
 * DX-GPUDECALS: a save of the decal floor, loaded into a new scene, draws the same picture at 0 px. The floor lives on the
 * GPU only, so the save reads it back through the Pixi worker (Decal.packSnapshot) and the load uploads it again
 * (Decal.applySnapshot); no thread reads a tile's bytes to judge it, the pictures are the judge.
 *
 * Side A is decalCaptureScene's still floor (a seeded burst of Decal.stamp calls over the whole world, drawn). Side B is
 * the same scene with `?saveLoad=1`: once the burst is drawn it saves the game and loads the save, which remounts the
 * scene, and the new scene stamps nothing (decalSnapshotParityScene.js). compareCaptures.mjs takes a canvas capture of each
 * side after --wait-ms and compares them byte for byte; --min-drawn fails two empty floors that would match. A page
 * error fails the run too: the scene reports a save without decal tiles, or a save or a load that threw.
 *
 *   node tests/bench/chrome/decalSnapshotParity.mjs [--backend webgl|webgpu|both] [--wait-ms 12000] [--min-drawn 20000]
 *     [--channel chrome|chromium] [--headless] [--save <dir>] [--query k=v ...] [any other compareCaptures flag]
 *
 * The default runs both backends, each in a browser of its own, headed (a real GPU needs a headed Chrome). Exit 0 when
 * every backend passes, 1 otherwise. A browser tool: the Node suite does not run it.
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const compareCaptures = path.resolve(here, '..', 'compareCaptures.mjs');
const SCENE = '/tests/bench/chrome/decalSnapshotParityScene.js';
const SCENE_EXPORT = 'DecalSnapshotParityScene';

/** The flags this tool owns; every other one goes to compareCaptures as it came. */
function parse(argv) {
  const opts = { backend: 'both', waitMs: '12000', minDrawn: '20000', passThrough: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--backend') opts.backend = argv[++i];
    else if (arg === '--wait-ms') opts.waitMs = argv[++i];
    else if (arg === '--min-drawn') opts.minDrawn = argv[++i];
    else opts.passThrough.push(arg);
  }
  if (!['webgl', 'webgpu', 'both'].includes(opts.backend)) throw new Error(`decalSnapshotParity: --backend is webgl, webgpu or both, not ${opts.backend}`);
  return opts;
}

const opts = parse(process.argv.slice(2));
const backends = opts.backend === 'both' ? ['webgl', 'webgpu'] : [opts.backend];
let failed = false;
for (const backend of backends) {
  console.log(`decalSnapshotParity: ${backend}`);
  const run = spawnSync(
    process.execPath,
    [
      compareCaptures,
      '--scene', SCENE,
      '--scene-export', SCENE_EXPORT,
      '--query', `backend=${backend}`,
      '--query-b', 'saveLoad=1',
      '--wait-ms', opts.waitMs,
      '--min-drawn', opts.minDrawn,
      ...opts.passThrough,
    ],
    { stdio: 'inherit' },
  );
  if (run.status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;
