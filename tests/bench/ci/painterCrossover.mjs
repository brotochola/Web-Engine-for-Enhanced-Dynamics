// node crossover2.mjs <tree> [rows,rows] [families] : µs to put back the rows that changed (reinsert_simd_inplace) against sorting all again
// (painter_order_simd), for keys of several shapes, by how many rows changed. The two take turns on the same frames.
const [rowsArg = '2000,13000,100000', famArg = 'feet1080,feet5000,zBands,fractional,rawBits,runsThatFail'] = process.argv.slice(2);
const at = (p) => new URL(`../../../${p}`, import.meta.url).href;
const { layoutRegions, NULL_GUARD_BYTES, painterStateLayout, painterStateRegions } = await import(at('src/util/wasmMemoryMap.js'));
const { painterRadixVariant, wasmPainterState } = await import(at('src/render/painterRadixClient.js'));
const { loadPainterVariants } = await import(at('tests/reference/painterVariants.mjs'));
const { orderSortKey, spriteYSortKey, zSortBand } = await import(at('src/util/sortIndexByKey.js'));
const { mulberry32 } = await import(at('tests/bench/benchMath.js'));
const FRAMES = 6;
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const bits = new Uint32Array(1); const asF = new Float32Array(bits.buffer);
const FAMILIES = {
  feet1080: (r) => spriteYSortKey(1080 * r(), 128),
  feet5000: (r) => spriteYSortKey(5000 * r(), 128),
  zBands: (r) => orderSortKey(spriteYSortKey(r() * 5000, 128), ((r() * 5) | 0) - 2, true, zSortBand(5000)),
  fractional: (r) => r() * 5000 * 128,
  rawBits: (r) => { do bits[0] = (r() * 2 ** 32) >>> 0; while (Number.isNaN(asF[0])); return asF[0]; },
  // Pairs of rows on one line for the first two thousand, then none: the runs are tried to the end of the list, and fail there.
  runsThatFail: (r, i, prev) => (i < 2048 && i % 2 ? prev : spriteYSortKey(5000 * r(), 128)),
};
for (const n of rowsArg.split(',').map(Number)) {
  const layout = layoutRegions([{ name: 'guard', owner: '-', bytes: NULL_GUARD_BYTES }, { name: 'keys', owner: '-', bytes: n * 4 * FRAMES }, ...painterStateRegions('w.', n, '-')]);
  const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
  const kernel = await loadPainterVariants(memory);
  const v = painterRadixVariant(kernel, 'simd_inplace', memory.buffer);
  const st = wasmPainterState(memory.buffer, painterStateLayout(layout.regions, 'w.', n));
  const keys = new Float32Array(memory.buffer, layout.regions.keys.byte, n * FRAMES);
  const byte = (f) => layout.regions.keys.byte + f * n * 4;
  const path = [...Array(FRAMES).keys(), ...Array.from({ length: FRAMES - 2 }, (_, k) => FRAMES - 2 - k)];
  const reinsert = v.reinsertChanged.length === 4 ? (f) => v.reinsertChanged(st, 0, n, byte(f)) : (f) => v.reinsertChanged(st, n, byte(f));
  console.log(`${n} rows, µs a call: put back / all again`);
  for (const fam of famArg.split(',')) {
    const cells = [];
    for (const changedRows of [0, 1, 10, Math.round(n * 0.01), Math.round(n * 0.1), Math.round(n * 0.5), n]) {
      const r = mulberry32(0x740 + changedRows);
      const make = FAMILIES[fam];
      for (let i = 0; i < n; i++) keys[i] = make(r, i, i ? keys[i - 1] : 0);
      for (let f = 1; f < FRAMES; f++) {
        for (let i = 0; i < n; i++) keys[f * n + i] = keys[(f - 1) * n + i];
        if (changedRows === n) for (let i = 0; i < n; i++) keys[f * n + i] = make(r, i, i ? keys[f * n + i - 1] : 0);
        else for (let k = 0; k < changedRows; k++) { const i = (r() * n) | 0; keys[f * n + i] = make(r, i, i ? keys[f * n + i - 1] : 0); }
      }
      v.painterOrder(st, 0, n, byte(0));
      const a = []; const b = []; let p = 0;
      const next = () => (p = (p + 1) % path.length, path[p]);
      const k = Math.max(1, Math.round(4e4 / n));
      for (let round = 0; round < 26; round++) {
        let t = performance.now();
        for (let j = 0; j < k; j++) if (reinsert(next()) < 0) throw new Error('not a permutation');
        a.push(((performance.now() - t) / k) * 1000);
        t = performance.now();
        for (let j = 0; j < k; j++) v.painterOrder(st, 0, n, byte(next()));
        b.push(((performance.now() - t) / k) * 1000);
      }
      cells.push(`${changedRows}: ${med(a.slice(8)).toFixed(0)} / ${med(b.slice(8)).toFixed(0)}`.padEnd(22));
    }
    console.log('  ' + fam.padEnd(13) + cells.join(''));
  }
}
