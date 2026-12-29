/** The counters of physics' command ring (box2dCommandRing.js's header), as Int32 counts that wrap. */
const RING_WRITE = 0;
const RING_READ = 1;

/** Every command claimed so far. @param {Int32Array} i32 the ring */
export const commandsClaimed = (i32) => Atomics.load(i32, RING_WRITE);

/** Every command a drain has taken. @param {Int32Array} i32 the ring */
export const commandsTaken = (i32) => Atomics.load(i32, RING_READ);

/** The commands claimed that no drain has taken yet. @param {Int32Array} i32 the ring */
export const commandsQueued = (i32) => (commandsClaimed(i32) - commandsTaken(i32)) | 0;
