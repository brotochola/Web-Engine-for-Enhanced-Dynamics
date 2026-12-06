// N-487: the `?casterWays=1` knob of the lit character scenes (lpcCrowdScene, adobePieceCaptureScene with ?lit=1): the
// characters take, in turn round the crowd, the ShadowCaster ways a character of layers honours, so a capture shows each
// next to the default: no shadow from the sun, none from the lamps, a paler one, a longer one, one on a wider base.
import WEED from '/src/index.js';

/** Whether the page asked for the ways (`?casterWays=1`). */
export const CASTER_WAYS = WEED.params?.get('casterWays') === '1';

/** The ways, each a call on the character's ShadowCaster (after its setSprite({ heightScale: 1 })); the first the default. */
const WAYS = [
  () => {},
  (caster) => caster.sun.clear(),
  (caster) => caster.lamps.clear(),
  (caster) => {
    caster.opacity = 0.4;
  },
  (caster) => caster.setSprite({ heightScale: 1.8 }),
  (caster) => {
    caster.baseRadius = 10;
  },
];

/**
 * Character `n` of the crowd (its spawn order) takes way n of WAYS, round and round.
 * @param {object} caster the character's shadowCaster
 * @param {number} n
 */
export function applyCasterWay(caster, n) {
  WAYS[(n >>> 0) % WAYS.length](caster);
}
