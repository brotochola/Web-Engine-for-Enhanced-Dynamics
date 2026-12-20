/**
 * E-692: whether a pose write in this thread is more than its columns and its mark. [POSE_WORK_RING] is 1 while
 * physics' command ring is bound (box2dCommandRing.js: a body may need telling), [POSE_WORK_STATIC] 1 while a type of
 * the scene declares isStatic (staticScenery.js: a grid to bin again). Transform.setPosition reads both words and the
 * shared link count inline: all 0, it writes the two columns and the mark and calls nothing. Words read in place, not
 * module lets behind calls: Chrome left those calls out of bunnyMark's tickAll (three calls a bunny, 20 % of logic at
 * 400 000 bunnies). On a SharedArrayBuffer for setterArgs.js's reason (E-473: TurboFan gives its words an immediate
 * address); a plain ArrayBuffer only on a page not yet isolated, where no frame runs. Imports nothing, so its two writers
 * and transform.js can all import it.
 */
export const POSE_WORK = new Int32Array(new (typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer)(8));
export const POSE_WORK_RING = 0;
export const POSE_WORK_STATIC = 1;
