// Who is alive, for a test that starts no worker and no scene.
import { GameObject } from '../../src/core/gameObject.js';

/** Calls `run`, and `look(i)` each time slot i's entity goes active: what another thread finds at that moment. */
export function atEachBirth(look, run) {
  const put = GameObject._putActive;
  GameObject._putActive = (i) => {
    put(i);
    look(i);
  };
  try {
    return run();
  } finally {
    GameObject._putActive = put;
  }
}
