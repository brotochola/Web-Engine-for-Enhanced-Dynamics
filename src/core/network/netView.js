// netView.js: what a client's camera looks at, on the host. Its misc worker says it when the camera has gone past what it said
// last, which has room to spare, or its zoom is another; the host then tells it of what is there to the pixel of its screen,
// and of the rest only what is far off (config.network tolerance, offScreenTolerance; netState.c net_measure).

import { Camera } from '../camera.js';
import { STATE_PACKET, VIEW_BYTES } from './statePacket.js';

/** Around what is seen, of its width and height each side: what comes in is told by then. */
const ROOM = 0.3;
/** Said again when less than this is left on a side, or the zoom is this much another. */
const LEAST_ROOM = 0.1;
const ZOOMED = 1.25;
/** At most this often, ms. */
const EVERY = 100;

/** The client's. */
export class ViewTeller {
  constructor() {
    this._now = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    this._packet = new DataView(new ArrayBuffer(VIEW_BYTES));
    /** What the host was told: its left, top, right, bottom and zoom. */
    this._said = new Float32Array(5);
    this.forget();
  }

  forget() {
    this._said.set([Infinity, Infinity, -Infinity, -Infinity, 1]);
    this._number = 0;
    this._nextAt = 0;
  }

  frame(now, channel, scene) {
    if (now < this._nextAt) return;
    const { left, top, right, bottom, width, height } = Camera.getViewportBounds(this._now);
    const { zoom } = Camera;
    if (!(width > 0 && height > 0 && zoom > 0)) return;
    const said = this._said;
    const x = width * LEAST_ROOM;
    const y = height * LEAST_ROOM;
    if (left - x >= said[0] && top - y >= said[1] && right + x <= said[2] && bottom + y <= said[3]
      && zoom < said[4] * ZOOMED && zoom * ZOOMED > said[4]) return;
    this._nextAt = now + EVERY;
    said[0] = left - width * ROOM;
    said[1] = top - height * ROOM;
    said[2] = right + width * ROOM;
    said[3] = bottom + height * ROOM;
    said[4] = zoom;
    const view = this._packet;
    view.setUint8(0, STATE_PACKET.VIEW);
    view.setUint8(1, scene);
    view.setUint32(4, ++this._number, true);
    for (let k = 0; k < 5; k++) view.setFloat32(8 + k * 4, said[k], true);
    channel.send(view.buffer);
  }
}

/** The host's: a client's word of it into its kernel, but for one older than view `last`. The newest's number. */
export function heardView(data, last, kernel) {
  if (data.byteLength !== VIEW_BYTES) return last;
  const view = new DataView(data);
  const number = view.getUint32(4, true);
  const [left, top, right, bottom, zoom] = [8, 12, 16, 20, 24].map((at) => view.getFloat32(at, true));
  if (number <= last || !(left <= right && top <= bottom && zoom > 0)) return last;
  kernel.view(left, top, right, bottom, zoom);
  return number;
}
