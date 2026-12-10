// The piece tables (src/core/pieceTables.js) as tests write and read them: a layer at a time, its piece and its placement
// together.
import { PLACE_FLOATS, PieceLayers } from '../../src/core/pieceTables.js';

const PLAIN = { texture: 0, x: 0, y: 0, rotC: 1, rotS: 0, scaleX: 1, scaleY: 1, alpha: 1, anchorX: 0.5, anchorY: 0.5 };

/**
 * The tables of `count` layers, each PLAIN but for what `layer(p)` gives.
 * @param {number} count
 * @param {(p: number) => Partial<typeof PLAIN>} [layer]
 */
export function pieceTablesOf(count, layer = () => ({})) {
  const layers = new PieceLayers();
  for (let p = 0; p < count; p++) {
    const l = { ...PLAIN, ...layer(p) };
    layers.add(layers.pieceOf(String(l.texture), l.anchorX, l.anchorY), l.x, l.y, l.rotC, l.rotS, l.scaleX, l.scaleY, l.alpha);
  }
  const tables = layers.tables();
  tables.pieceSpriteNames.forEach((name, piece) => { tables.pieceTextureId[piece] = Number(name); });
  return tables;
}

/** Layer `p` of an asset. */
export function layerOf(asset, p) {
  const piece = asset.layerPiece[p];
  const [x, y, rotC, rotS, scaleX, scaleY, alpha] = asset.places.subarray(asset.layerPlace[p] * PLACE_FLOATS);
  return {
    sprite: asset.pieceSpriteNames?.[piece], texture: asset.pieceTextureId[piece], x, y, rotC, rotS, scaleX, scaleY, alpha,
    anchorX: asset.pieceAnchor[piece * 2], anchorY: asset.pieceAnchor[piece * 2 + 1],
  };
}
