// Where each floor lies. The world is three zones side by side, one per way a floor brings its relief to the light:
//
//   street    a worldRect shader floor whose shader has a normalFragment (cobbles computed per pixel)
//   terrace   a tilemap whose assets entry has a normalMap (clay pavers drawn with their normals by a tool)
//   garden    a tilemap whose assets entry has a heightMap (Predator's tileset and a greyscale height twin of it)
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
  {
    key: 'terrace',
    title: 'Terrace: a tilemap with a normalMap',
    api: "assets.tilemaps.terrace = { json, png, normalMap: 'terrace_n.png' }",
    note: 'RGB normals (green up), a twin of the tileset; a flipped tile turns its normals with it.',
  },
  {
    key: 'garden',
    title: 'Garden: a tilemap with a heightMap',
    api: "assets.tilemaps.garden = { json, png, heightMap: { png: 'garden_height.png', gray: 4 } }",
    note: 'Greyscale heights, white = 4 px; the engine derives the normals inside each tile.',
  },
];

/** The zone a world x lies in (0, 1 or 2), clamped to the world. */
export function zoneAt(x) {
  const i = Math.floor(x / ZONE_W);
  return i < 0 ? 0 : i > 2 ? 2 : i;
}
