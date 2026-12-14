// A game file does not import the engine: it reads the WEED global, which the page and every worker define before they
// load it. Import this first in a Node test that loads a game file, as the page imports the engine first.
import WEED from '../../src/index.js';

if (globalThis.WEED === undefined) globalThis.WEED = WEED;
