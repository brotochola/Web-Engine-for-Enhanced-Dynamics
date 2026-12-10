import { Gamepad } from './gamepad.js';
import { Keyboard } from './keyboard.js';
import { Mouse } from './mouse.js';

/**
 * What was pressed during a pause belongs to the menu on screen, not to the game: the first frame after it starts from
 * the input as it is now, so the space that closed the menu is not a jump. Each thread keeps its own counts, so each
 * calls this for itself, before that frame's updateEdgeFlags.
 */
export function dropPausedPresses() {
  Keyboard.updateEdgeFlags();
  Gamepad.updateEdgeFlags();
  Mouse._dropPausedPresses();
}
