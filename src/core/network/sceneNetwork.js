// sceneNetwork.js: who a page is in a scene (scene.network), and as what the scene's config tells its workers. All a scene
// with no network loads of it.

import { NET_ROLE } from './netStateLayout.js';

/** scene.network of a scene of one page: its page is its own host. */
export const NO_NETWORK = Object.freeze({ active: false, isHost: true, isClient: false, player: 0 });
export const NETWORK_HOST = Object.freeze({ active: true, isHost: true, isClient: false, player: 0 });
export const NETWORK_CLIENT = Object.freeze({ active: true, isHost: false, isClient: true, player: 1 });

/** config.network.role: 0 for a scene of one page. */
export function networkRoleOf(network) {
  return !network?.active ? 0 : network.isHost ? NET_ROLE.HOST : NET_ROLE.CLIENT;
}
