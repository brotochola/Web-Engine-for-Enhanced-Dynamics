/**
 * E-726: the scan of the living (wasm/liveList.c) under ASan. A column malloc'd at exactly its slots' bytes, a list
 * malloc'd at exactly the room of its stretch (its count, the ids before, one for each slot) and the offsets' table: a
 * flag read past the last slot, or an id written past the room, is a report. Stretches begin anywhere and end at the
 * column's last byte or before it, with nobody, a few, half, nearly all and all of the slots alive, and ids of 2 and 4
 * bytes. The ids must be the JavaScript scan's (src/util/liveList.js).
 */
import { rng } from '../asanCases.mjs';

const SLOTS = [1, 7, 15, 16, 17, 31, 33, 64, 100, 1000, 5000];
const SHARES = [0, 0.03, 0.5, 0.97, 1];

async function listCase(ctx, seed, slots, share, Ids) {
  const { session } = ctx;
  const { listLive, wordsOf } = await ctx.importRepo('src/util/liveList.js');
  const { fillOffsets } = await ctx.importRepo('src/core/liveListLayout.js');
  const r = rng(seed);
  const under = (n) => Math.floor(r() * n);
  const value = 1 + under(3);
  const bytes = session.alloc(Uint8Array, slots, 'Transform.active');
  const twinBytes = new Uint8Array((slots + 3) & ~3);
  for (let e = 0; e < slots; e++) twinBytes[e] = bytes[e] = r() >= share ? 0 : r() < 0.9 ? value : 4;
  const from = r() < 0.5 ? 0 : under(slots);
  const to = r() < 0.7 ? slots : from + under(slots - from + 1);
  const before = under(5);
  const list = session.alloc(Ids, 1 + before + to - from, 'list');
  const twin = new Ids(list.length);
  const offsets = session.malloc(256 * 8, 'offsets', 0, 64);
  fillOffsets(session.memory.buffer, offsets);
  const scan = session.fn(Ids === Uint32Array ? 'live_list_u32' : 'live_list_u16');
  const n = scan(bytes.byteOffset, value, from, to, list.byteOffset, before, offsets);
  const want = listLive(twinBytes, wordsOf(twinBytes), value, from, to, twin, before);
  let k = n === want ? before + 1 : 0;
  while (k > 0 && k <= n && list[k] === twin[k]) k++;
  return { calls: 1, rows: to - from, mismatch: k > n ? null : `${n} listed of ${want}, the first that differs: ${k}` };
}

export default {
  name: 'liveList',
  sources: ['wasm/liveList.c'],
  exports: ['live_list_u16', 'live_list_u32'],

  async groups({ quick }) {
    return [Uint16Array, Uint32Array].map((Ids, width) => ({
      label: `ids of ${Ids.BYTES_PER_ELEMENT} bytes`,
      cases: SLOTS.flatMap((slots, s) => SHARES.flatMap((share, h) => Array.from({ length: quick ? 2 : 8 }, (_, i) => ({
        label: `${slots} slots, ${share * 100} % alive, world ${i}`,
        run: (ctx) => listCase(ctx, 1 + width * 100000 + s * 1000 + h * 100 + i, slots, share, Ids),
      })))),
    }));
  },
};
