// fileActions.js – the actions demos/img/lpc's characters have, for the scenes that load only a few of them.

/** Every action of the files (the generator's export of 2026-12-14). One a later export adds loads until it is listed. */
const LPC_FILE_ACTIONS = [
  'shotgun_walk', 'shotgun_run', 'shotgun_shoot', 'shotgun_aim', 'shotgun_aim_walk', 'shotgun_aim_back',
  'shotgun_raise', 'shotgun_lower', 'shotgun_butt', 'm16_walk', 'm16_run', 'm16_shoot', 'm16_aim', 'm16_aim_walk',
  'm16_aim_back', 'm16_raise', 'm16_lower', 'm16_butt', 'ak47_walk', 'ak47_run', 'ak47_shoot', 'ak47_aim',
  'ak47_aim_walk', 'ak47_aim_back', 'ak47_raise', 'ak47_lower', 'ak47_butt', 'pistol_walk', 'pistol_run',
  'pistol_shoot', 'pistol_aim', 'pistol_aim_walk', 'pistol_aim_back', 'pistol_raise', 'pistol_lower', 'pistol_whip',
  'revolver_walk', 'revolver_run', 'revolver_shoot', 'revolver_aim', 'revolver_aim_walk', 'revolver_aim_back',
  'revolver_raise', 'revolver_lower', 'revolver_whip', 'bazooka_walk', 'bazooka_run', 'bazooka_shoot', 'bazooka_aim',
  'bazooka_aim_walk', 'bazooka_aim_back', 'bazooka_raise', 'bazooka_lower', 'fall_forward', 'fall_backward', 'get_up',
  'die_shot_gut', 'die_shot_knockback', 'die_shot_spin', 'walk_look_up', 'walk_look_left', 'walk_look_down',
  'walk_look_right', 'run_look_up', 'run_look_left', 'run_look_down', 'run_look_right', 'idle_look_up',
  'idle_look_left', 'idle_look_down', 'idle_look_right', 'phone_look_idle', 'phone_idle', 'phone_look_walk',
  'phone_walk', 'hands_up', 'kneel_hands_up', 'hit_front', 'hit_back', 'talk', 'guard', 'jab', 'cross', 'kick',
  'shove', 'baton_strike', 'bag_walk', 'bag_idle', 'panic_run', 'cower', 'hurt_walk', 'blast_launch', 'blast_fly',
  'blast_land', 'throw', 'spellcast', 'thrust', 'walk', 'slash', 'shoot', 'hurt', 'climb', 'idle', 'jump', 'sit',
  'emote', 'run', 'watering', 'combat', '1h_slash', '1h_backslash', '1h_halfslash',
];

/** A character's `excludedActions` for a scene that plays only `played`: the others' pieces take no room in its atlas. */
export function allActionsBut(played) {
  return LPC_FILE_ACTIONS.filter((action) => !played.includes(action));
}
