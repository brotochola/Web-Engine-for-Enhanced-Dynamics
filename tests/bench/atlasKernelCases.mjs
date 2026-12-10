// What the bench of the atlas's kernel times (atlasPackMicrobench.mjs): a pack of an atlas's rectangles. Browser-safe.

/** A baked atlas's distinct rectangles in the order the pack places them (largest side first), for an 8192 px page. */
export function rectsOfBakedAtlas(json, rects = Infinity) {
  const seen = new Map();
  for (const { frame, page = 0 } of Object.values(json.frames)) seen.set(`${page},${frame.x},${frame.y}`, frame);
  const sizes = [...seen.values()].sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h)).slice(0, rects).flatMap((r) => [r.w, r.h]);
  return { width: 8192, height: 8192, padding: 2, sizes, count: sizes.length >> 1 };
}

/** Packs `data` with `Packer`; returns placements [x, y, …] (-1 where a rectangle did not fit) and how many free rectangles are left. */
export function packAtlasRects(Packer, data, count = data.count) {
  const packer = new Packer(data.width, data.height, data.padding);
  const sizes = data.sizes.slice(0, 2 * count);
  if (typeof packer.insertAll === 'function') return { placed: packer.insertAll(sizes), free: packer.freeCount };
  const placed = new Int32Array(2 * count).fill(-1);
  for (let i = 0; i < 2 * count; i += 2) {
    const r = packer.insert(sizes[i], sizes[i + 1]);
    if (r !== null) placed.set([r.x, r.y], i);
  }
  return { placed, free: packer.freeCount };
}
