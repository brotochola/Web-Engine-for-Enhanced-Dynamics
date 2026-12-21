// Who is who, at a glance (facu, 2026-12-18): a dot over the head drawn by WeedJS (a decoration hung from the person,
// not HTML). Red for the enemies (the officers, and the civilians fighting the player while they do), green for the
// player's allies. The dot is the lamps' halo frame (_lightHalo): drawn after the light, added, so neither the shade
// nor the night darkens it.

const { Decoration, GameObject } = WEED;

export const ENEMY_DOT = 0xff1a1a;
export const FRIEND_DOT = 0x22ff44;
/** Its size (px of halo radius), and how high over the feet it hangs (px: over an LPC head at the people's size). */
const DOT_PX = 5;
const DOT_ABOVE_PX = 46;

/** Hang a dot of `tint` over person i: its decoration index, -1 when the pool had none. */
export function addDot(i, tint, alpha = 1) {
  const scale = DOT_PX / 100;
  return GameObject.addDecoration(i, '_lightHalo', 0, -DOT_ABOVE_PX, scale, scale, 6, {
    tint, alpha, anchorX: 0.5, anchorY: 0.5, inheritParentRotation: false,
  });
}

/** Show (or hide) dot `dot` (-1: none). */
export function showDot(dot, on) {
  if (dot >= 0) Decoration.setAlpha(dot, on ? 1 : 0);
}
