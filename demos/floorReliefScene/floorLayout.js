// Where each floor lies, and what the HUD says of it. The first floor is three zones side by side:
//
//   street    a worldRect shader floor whose shader has a normalFragment (cobbles computed per pixel)
//   terrace   a tilemap that brings its relief one of four ways, which M switches (TERRACE_WAYS): a normalMap drawn
//             with the tileset, a heightMap the engine derives the normals from, a heightMap the page makes from the
//             tileset's pixels as the scene loads, or none
//   garden    a tilemap whose assets entry has a heightMap (Predator's tileset and a greyscale height twin of it)
//
// F puts one floor over the whole world instead (FLOORS): a sidewalk, a TILING layer whose repeating picture has a
// heightMap, or a plaza, a STATIC picture the world's size with a normalMap.
//
// The street is the left zone because a worldRect starts at the world's corner: its rectangle is exactly the zone.
// The scene, the asset tools (tools/) and the demo's test read these numbers, so a map and the scene never disagree.

/**
 * One zone's width in world px: 12 tiles of the terrace's 32 px, 16 of the garden's 24 px. The world (1152 x 672) fits a
 * 1280 x 720 window at zoom 1 or more, where the relief shows whole at lighting.resolution 0.5.
 */
export const ZONE_W = 384;
/** The world's height: 21 terrace tiles, 28 garden tiles. */
export const WORLD_H = 672;
export const WORLD_W = ZONE_W * 3;

/** Tile sizes of the two tilemaps (the garden's is its tileset's, demos/img/tilemap/2.png). */
export const TERRACE_TILE = 32;
export const GARDEN_TILE = 24;
/** The px the terrace's height map's white stands for (its pavers stand 2 px above the joints, leaning up to 0.7 px). */
export const TERRACE_MAX_HEIGHT = 3;
/** The px of the terrace's heights the page makes from its tileset: dark joints low, light faces high. */
export const TERRACE_BROWSER_MAX_HEIGHT = 2.5;

/** The sidewalk's tile (a nine-pane slab) in px, its picture 2 x 2 of them; its height map's white in px. */
export const SIDEWALK_TILE = 48;
export const SIDEWALK_MAX_HEIGHT = 3;

/**
 * The zones, left to right: what the HUD says while the beam is on one. `api` is the line of the config that gives the
 * zone its relief, `note` what it holds.
 */
export const ZONES = [
  {
    key: 'street',
    title: 'Street: a shader floor with a normalFragment',
    api: 'layers.street.shader = { fragment, normalFragment, worldRect }',
    note: "A second fragment over the same rectangle and uniforms writes each pixel's normal as n * 0.5 + 0.5.",
  },
  // The terrace's lines are its way's (TERRACE_WAYS), whichever M shows.
  { key: 'terrace' },
  {
    key: 'garden',
    title: 'Garden: a tilemap with a heightMap',
    api: "assets.tilemaps.garden = { json, png, heightMap: { png: 'garden_height.png', maxHeight: 4 } }",
    note: 'Greyscale heights, white = 4 px; the engine derives the normals inside each tile.',
  },
];

/**
 * The terrace's four ways to its relief, which M switches: the same tilemap each time (terrace.json on terrace.png),
 * its assets entry with one map, the other or none. `layer` is the scene's layer, and tilemap entry, that shows it.
 */
export const TERRACE_WAYS = [
  {
    key: 'artist',
    label: 'made by an artist',
    layer: 'terrace',
    title: 'Terrace: a normalMap drawn with the tileset',
    api: "assets.tilemaps.terrace = { json, png, normalMap: 'terrace_n.png' }",
    note: 'RGB normals (green up), a twin of the tileset made with it (tools/makeTerrace.mjs); a flipped tile turns its normals.',
  },
  {
    key: 'engine',
    label: 'made by the engine',
    layer: 'terraceHeights',
    title: 'Terrace: a heightMap, the normals made by the engine',
    api: `assets.tilemaps.terrace = { json, png, heightMap: { png: 'terrace_height.png', maxHeight: ${TERRACE_MAX_HEIGHT} } }`,
    note: `Greyscale heights from the same tool, white = ${TERRACE_MAX_HEIGHT} px; the engine derives the normals inside each tile as it loads.`,
  },
  {
    key: 'browser',
    label: 'made in the browser',
    layer: 'terraceBrowser',
    title: "Terrace: heights the page makes from the tileset's pixels",
    api: `assets.tilemaps.terrace = { json, png, heightMap: { png: URL.createObjectURL(blob), maxHeight: ${TERRACE_BROWSER_MAX_HEIGHT} } }`,
    note: 'No map shipped: before the scene loads, browserHeights.js turns terrace.png into heights (dark low) and a PNG blob.',
  },
  {
    key: 'flat',
    label: 'none (flat)',
    layer: 'terraceFlat',
    title: 'Terrace: no maps',
    api: 'assets.tilemaps.terrace = { json, png }',
    note: 'Without a normalMap or a heightMap a tilemap is lit as a flat floor.',
  },
];

/**
 * The floors F switches between: the three zones, or one floor over the whole world. `relief` and `flat` are the
 * floor's layer with its map and its twin without (what R shows).
 */
export const FLOORS = [
  { key: 'zones', label: 'three zones' },
  {
    key: 'sidewalk',
    label: 'a tiling picture',
    relief: 'sidewalk',
    flat: 'sidewalkFlat',
    title: 'Sidewalk: a TILING layer with a heightMap',
    api: `layers.sidewalk = { kind: LAYER_KIND.TILING, texture: 'sidewalk', heightMap: { png: 'sidewalk_height.png', maxHeight: ${SIDEWALK_MAX_HEIGHT} } }`,
    note: 'Nine-pane slabs, one 96 px picture repeated; the engine derives the normals wrapping round its edges: no seams.',
  },
  {
    key: 'plaza',
    label: 'one big picture',
    relief: 'plaza',
    flat: 'plazaFlat',
    title: 'Plaza: a STATIC picture with a normalMap',
    api: "layers.plaza = { kind: LAYER_KIND.STATIC, texture: 'plaza', normalMap: 'plaza_n.png' }",
    note: 'One picture the size of the world (1152 x 672) and its RGB normal map (tools/makePlaza.mjs).',
  },
];

/** The zone a world x lies in (0, 1 or 2), clamped to the world. */
export function zoneAt(x) {
  const i = Math.floor(x / ZONE_W);
  return i < 0 ? 0 : i > 2 ? 2 : i;
}
