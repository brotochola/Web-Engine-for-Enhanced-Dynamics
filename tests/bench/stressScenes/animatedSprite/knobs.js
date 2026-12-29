// animatedSpriteStressScene's query, read here once by the scene (the main thread) and its walkers (every worker): what each
// knob means is in the scene's header.

const param = (name) => WEED.params?.get(name) ?? null;

/** How many of `of` sprites a knob asks for: `0`, `1`, `half`, `all` or a number; `fallback` when it is left out. */
function howMany(name, of, fallback) {
  const word = param(name);
  if (word === null || word === '') return fallback;
  if (word === 'all') return of;
  if (word === 'half') return Math.floor(of / 2);
  const n = Math.floor(Number(word));
  return n >= 0 ? Math.min(n, of) : fallback;
}

/** Whether the i-th of `of` is one of `n` spread evenly over them. */
export const isOneOf = (i, n, of) => Math.floor(((i + 1) * n) / of) > Math.floor((i * n) / of);

export const WORLD = { w: 1920, h: 1080 };
export const SPRITES = Math.max(1, howMany('sprites', 500000, 100000));
export const PLAYING = howMany('playing', SPRITES, SPRITES);
export const MOVING = howMany('moving', SPRITES, 0);
export const TILED = howMany('tiled', SPRITES, 0);
export const CASTERS = howMany('shadows', SPRITES, 0);
export const LAMPS = howMany('lamps', 4096, 0);
export const Y_SORT = param('ysort') === '1';
export const DIRECTIONAL = param('directional') === '1';
export const BACKEND = param('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const LOGIC_WORKERS = Math.max(1, howMany('logic', 4, 1));
/** Who packs and sorts the sprites for the GPU: null leaves the engine's default. */
export const PACK = param('pack') === 'preRender' || param('pack') === 'pixi' ? param('pack') : null;
