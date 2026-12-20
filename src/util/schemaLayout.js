/**
 * An ARRAY_SCHEMA entry resolved: a TypedArray constructor, or `{ type, length, entityId }` for a column of several
 * elements an entity (polygon vertices: length 8). `entityId: true` marks a column SaveGame remaps through the restore
 * id map (empty is entityIdNone, not 0). Component._schemaEntry, and the physics host's binds of the components.
 * @returns {{ type: Function, length: number, entityId: boolean }}
 */
export function schemaEntry(typeOrSpec) {
  if (typeOrSpec && typeof typeOrSpec === 'object' && typeOrSpec.type) {
    return {
      type: typeOrSpec.type,
      length: typeOrSpec.length | 0 || 1,
      entityId: typeOrSpec.entityId === true,
    };
  }
  return { type: typeOrSpec, length: 1, entityId: false };
}

/**
 * E-691 (E-113's rule): where the next column or region starts after one that ends at `end` bytes from its block's
 * start: a cache line past the next line boundary. Back to back, columns of 1 024·k entries start a multiple of 4 KB
 * apart: a store to one and a later load of another with the same low 12 bits wait on each other (4K aliasing), and a
 * row's columns share one L1 set (R-2991: the bunny collect 26 % slower, the child walk 3x). A line between them puts
 * each in a set of its own; only columns 16 or more apart can meet again (steps of 64 B plus sizes in KB). Not int32
 * math: a block or a memory past 2 GB must come out past 2 GB, not negative (N-685), so its size is refused.
 * @param {number} end
 * @returns {number}
 */
export function nextColumnByte(end) {
  return Math.ceil(end / 64) * 64 + 64;
}

/**
 * E-691: `channels` arrays of `count` elements of `elementBytes` each, the first at 0 and each next one at
 * nextColumnByte past the one before (Transform's pose without physics: createWeedPosePayload): their byte offsets and
 * the bytes they span.
 * @param {number} count
 * @param {number} channels
 * @param {number} elementBytes
 * @returns {{ offsets: number[], bytes: number }}
 */
export function layChannels(count, channels, elementBytes) {
  const offsets = [];
  let end = 0;
  for (let c = 0; c < channels; c++) {
    const at = c === 0 ? 0 : nextColumnByte(end);
    offsets.push(at);
    end = at + count * elementBytes;
  }
  return { offsets, bytes: end };
}

/**
 * CR-19: an ARRAY_SCHEMA laid out in a buffer, the walk Component and SharedResource each wrote twice (once to size the
 * buffer, once to bind it). The first column starts at `offset`, each next one at nextColumnByte past the one before
 * (counted from `offset`, so a block lies the same from any multiple of 8), each at a multiple of its element size, and
 * holds count * length elements; with a buffer, bind(name, view, entry) receives each column's view. A count of 0 lays
 * every (empty) column at `offset`.
 * @param {Object} schema field name -> a TypedArray constructor or a spec entryOf resolves
 * @param {(spec: any) => { type: Function, length: number }} entryOf
 * @param {number} count elements per unit length (a component's instances; 1 for a shared resource)
 * @param {number} offset the first column's earliest byte
 * @param {ArrayBufferLike | null} buffer null to size only
 * @param {((name: string, view: ArrayBufferView, entry: object) => void) | null} bind
 * @returns {number} the byte past the last column
 */
export function laySchema(schema, entryOf, count, offset, buffer, bind) {
  const start = offset;
  let end = offset;
  for (const name of Object.keys(schema)) {
    const entry = entryOf(schema[name]);
    const type = entry.type;
    const bytes = type.BYTES_PER_ELEMENT;
    const remainder = offset % bytes;
    if (remainder !== 0) offset += bytes - remainder;
    const elements = count * entry.length;
    if (buffer !== null) bind(name, new type(buffer, offset, elements), entry);
    end = offset + elements * bytes;
    offset = elements > 0 ? start + nextColumnByte(end - start) : end;
  }
  return end;
}
