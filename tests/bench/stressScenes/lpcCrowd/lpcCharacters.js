// The .lpc characters of demos/img/lpc (its index.json, in that order: a man and a woman in turn, then the police), as
// the bench scenes deal them: lpcCrowdScene's and pieceSpriteScene's ?variety=<n> take the first n.

/** Their asset names. */
export const LPC_CHARACTERS = [
  ...Array.from({ length: 43 }, (_, k) => `${k % 2 ? 'w' : 'm'}${String((k >> 1) + 1).padStart(2, '0')}`),
  'police-man', 'police-woman', 'police-classic-man', 'police-classic-woman',
];

/** The URL of character `name`'s file. */
export function lpcCharacterUrl(name) {
  return `/demos/img/lpc/${name}.lpc`;
}

/** assets.LpcCharacters for these names, every action of each. */
export function lpcCharacterAssets(names) {
  return Object.fromEntries(names.map((name) => [name, { url: lpcCharacterUrl(name) }]));
}

/** Where the bench's generated inputs go (bakeCrowdAtlases.mjs's atlases, atlasFillPng.mjs's fillers): out of git. */
export const LPC_GENERATED_DIR = '/tests/results/lpcCrowd';
