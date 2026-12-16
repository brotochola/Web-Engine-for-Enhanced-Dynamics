/**
 * A worker's kind as today's tools name it, read from what a revision wrote: a bench report, a trace, frame clock
 * samples, a saved measure. The misc worker was the particle worker until v0.20 (its kind and frame clock slot
 * 'particle', its file particleWorker.js, its global self.particleWorker): a side measured on such a revision pairs with
 * today's under 'misc'.
 */
const OLD_KINDS = Object.freeze({ particle: 'misc' });

/** `kind` as today's revision names it (the same string for every kind that was not renamed). */
export function workerKind(kind) {
  return Object.hasOwn(OLD_KINDS, kind) ? OLD_KINDS[kind] : kind;
}
