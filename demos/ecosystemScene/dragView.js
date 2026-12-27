// dragView.js: a drag moves the view, and two fingers zoom it.

const { Camera } = WEED;

/** The place of the world under a pointer's event. */
export function placeOf({ clientX, clientY }) {
  const zoom = Camera.zoom * (innerWidth / (Camera.canvasWidth || innerWidth));
  return [Camera.centerX + (clientX - innerWidth / 2) / zoom, Camera.centerY + (clientY - innerHeight / 2) / zoom];
}

/** And the px of the page where a place of the world is. */
export function pageOf(x, y) {
  const zoom = Camera.zoom * (innerWidth / (Camera.canvasWidth || innerWidth));
  return [innerWidth / 2 + (x - Camera.centerX) * zoom, innerHeight / 2 + (y - Camera.centerY) * zoom];
}

/** Listens until the function it returns is called. What starts on an element of `notOn` (a selector) moves nothing. */
export function dragView(maxZoom, notOn) {
  const touches = new Map();
  let spread = 0;
  const down = (event) => {
    if (event.target.closest?.(notOn)) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    spread = 0;
  };
  const move = (event) => {
    const from = touches.get(event.pointerId);
    if (!from) return;
    const zoom = Camera.zoom * (innerWidth / (Camera.canvasWidth || innerWidth));
    Camera.centerOn(
      Camera.centerX - (event.clientX - from.x) / zoom / touches.size,
      Camera.centerY - (event.clientY - from.y) / zoom / touches.size,
    );
    from.x = event.clientX;
    from.y = event.clientY;
    if (touches.size !== 2) return;
    const [a, b] = [...touches.values()];
    const now = Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
    if (spread > 0) Camera.setZoom(Math.min(maxZoom, (Camera.zoom * now) / spread));
    spread = now;
  };
  const up = (event) => touches.delete(event.pointerId);
  const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]];
  for (const [type, listener] of listeners) addEventListener(type, listener);
  return () => listeners.forEach(([type, listener]) => removeEventListener(type, listener));
}
