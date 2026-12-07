/**
 * A released version's bundles, from npm. Since N-164 dist/ is built, never committed, so no revision holds its bundles in
 * git; a version on npm holds them as they shipped. measure:all reads their bytes from here and sceneAb's bundle mode runs
 * them (a revision whose package.json names a version npm does not have gets none).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PACKAGE_NAME = '@weed.js/engine';

/**
 * Copies the dist/ files of `${PACKAGE_NAME}@${version}` from npm into `destDir`.
 * @returns {string[] | null} the names copied, or null when npm has no such version (or cannot be reached)
 */
export function publishedDist(version, destDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-npm-'));
  try {
    // npm is npm.cmd on Windows and needs a shell there; the arguments hold no spaces.
    const packed = spawnSync('npm', ['pack', `${PACKAGE_NAME}@${version}`, '--pack-destination', tmp, '--silent'], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    if (packed.status !== 0) return null;
    const tarball = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
    if (!tarball) return null;
    // A relative name with cwd: GNU tar reads "C:\..." as a remote host.
    const untar = spawnSync('tar', ['-xzf', tarball], { cwd: tmp, encoding: 'utf8' });
    if (untar.status !== 0) return null;
    const from = path.join(tmp, 'package', 'dist');
    if (!fs.existsSync(from)) return null;
    fs.mkdirSync(destDir, { recursive: true });
    const names = fs.readdirSync(from);
    for (const name of names) fs.cpSync(path.join(from, name), path.join(destDir, name), { recursive: true });
    return names;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
