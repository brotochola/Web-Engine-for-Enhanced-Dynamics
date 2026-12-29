// PlayerInput: which player drives an entity, and what that player presses. A game says it in the spawn,
// Sheep.spawn({ playerId, x, y }), and reads it in tick(): this.playerInput.keyboard.d. On a page alone the player is 0, and
// its keyboard this computer's; in a scene played over the network the host reads every player's (docs/guide/MULTIPLAYER.md).
// What a row holds is the player's id, in shared memory, so any logic worker's tick reads the same player.

import { Component } from '../core/component.js';
import { Network } from '../core/network/network.js';
import { warnOnce } from '../util/dxWarn.js';

/** The playerId of an entity that nobody drives: its keyboard, mouse and gamepad have nothing pressed. */
export const NOBODY = -1;
const MOST_PLAYERS = 64;

export class PlayerInput extends Component {
  static ARRAY_SCHEMA = {
    /** 0 to 63, as Network.playerIds; -1, nobody. */
    playerId: Int8Array,
  };

  /** Its player's keyboard, used as Keyboard: keyboard.w, keyboard.isPressed(' '). */
  get keyboard() {
    return Network.getPlayerInput(PlayerInput.playerId[this.index]).keyboard;
  }

  /** Its player's mouse, used as Mouse; x and y in the world, wherever that player's camera looks. */
  get mouse() {
    return Network.getPlayerInput(PlayerInput.playerId[this.index]).mouse;
  }

  /** Its player's gamepads, used as Gamepad. */
  get gamepad() {
    return Network.getPlayerInput(PlayerInput.playerId[this.index]).gamepad;
  }

  /** A spawn's: whoever its config says drives entity i, and nobody when it says none (no one of the slot's last entity). */
  static _spawned(i, playerId, EntityClass) {
    const given = playerId !== undefined && playerId !== null;
    const known = Number.isInteger(playerId) && playerId >= NOBODY && playerId < MOST_PLAYERS;
    this.playerId[i] = known ? playerId : NOBODY;
    if (given && !known) {
      warnOnce(EntityClass.name, 'player-id', `${EntityClass.name}.spawn({ playerId }): a player's id, a number from 0 to ${MOST_PLAYERS - 1} as Network.onPlayerJoined gives it; not ${typeof playerId === 'object' ? 'an object' : String(playerId)}. Nobody drives it`);
    }
  }
}

export default PlayerInput;
