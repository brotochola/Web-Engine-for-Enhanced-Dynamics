// The child walk in JavaScript that logic ran before wasm/childCompose.c took every scene's (N-711): ChildLinks.walk, as
// it was in src/core/childLinks.js. The kernel's tests compare it with the kernel (tests/node/childComposeWasm.test.js),
// and the child walk bench times it against the kernel (tests/bench/childComposeCases.mjs). walkReference(links, n) walks
// the first n entries of a ChildLinks' list (built by its refresh) over the columns it is bound to, and queues an orphan
// with links.queueOrphan, as the kernel's caller does.
import { CHILD_BODYLESS } from '../../src/core/childLinks.js';

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;

/**
 * Orphans found, every child's height, each body-less child written (a kinematic child is Box2D's). Returns the orphans
 * queued.
 * @param {import('../../src/core/childLinks.js').ChildLinks} links
 * @param {number} n
 */
export function walkReference(links, n) {
  const list = links.list;
  const kind = links.kind;
  const parent = links.parent;
  const none = links.none;
  const active = links.active;
  const life = links.life;
  const parentLife = links.parentLife;
  const queued = links.queued;
  const x = links.x;
  const y = links.y;
  const rotation = links.rotation;
  const rotC = links.rotC;
  const rotS = links.rotS;
  const localX = links.localX;
  const localY = links.localY;
  const localRot = links.localRot;
  const z = links.z;
  const localZ = links.localZ;
  const cosT = links.cos;
  const sinT = links.sin;
  const turn = links.turn;
  let orphans = 0;
  for (let k = 0; k < n; k++) {
    const c = list[k];
    // A child spawning (0) or despawning (2) is left alone, as is one already queued.
    if (active[c] !== 1 || queued[c] !== 0) continue;
    const p = parent[c];
    // Unlinked since the list was built: the version moved, the next frame rebuilds.
    if (p === none) continue;
    // Its parent's life moved (it despawned), or its parent is an orphan this walk queued: the subtree goes.
    if (life[p] !== parentLife[c] || queued[p] !== 0) {
      links.queueOrphan(c);
      orphans++;
      continue;
    }
    // Not active in the same life: still spawning (on a logic worker), or its despawn is under way.
    if (active[p] !== 1) continue;
    // DX-WORLD3D: every child's height, a kinematic one's too (Box2D has none).
    z[c] = z[p] + localZ[c];
    if (kind[k] !== CHILD_BODYLESS) continue;
    const lr = localRot[c];
    if (lr !== turn[k]) {
      turn[k] = lr;
      cosT[k] = Math.cos(lr);
      sinT[k] = Math.sin(lr);
    }
    const pc = rotC[p];
    const ps = rotS[p];
    const lx = localX[c];
    const ly = localY[c];
    x[c] = x[p] + pc * lx - ps * ly;
    y[c] = y[p] + ps * lx + pc * ly;
    const lc = cosT[k];
    const ls = sinT[k];
    rotC[c] = pc * lc - ps * ls;
    rotS[c] = ps * lc + pc * ls;
    let r = rotation[p] + lr;
    if (r > PI) r -= TWO_PI;
    else if (r <= -PI) r += TWO_PI;
    rotation[c] = r;
  }
  return orphans;
}

/** A ChildLinks' frame as its compose was, on the reference walk: the list again if a link changed, the walk, the publish. */
export function composeReference(links) {
  if (links.words.length === 0) return;
  links.refresh();
  const n = links.count;
  if (n > 0) walkReference(links, n);
  if (links.publishDue) links.publish();
}
