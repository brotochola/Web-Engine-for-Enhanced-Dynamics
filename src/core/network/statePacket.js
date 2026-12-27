// statePacket.js: the header of what goes on the state channel. Every packet stands alone: which send it is of, when that
// was on the host, and (movement) the units netState.c packs after it.

/** A state packet's first byte. */
export const STATE_PACKET = Object.freeze({
  /** Client to host: its misc worker hears the channel. No header but this byte. */
  READY: 1,
  /** Units that moved. With none, the host's clock alone: a send always has a packet. */
  MOVE: 2,
  /** Units that moved or turned: with their direction. */
  TURN: 3,
});

/** type u8, scene u8, units u16, send u32, host's clock i32 (TIMES_A_MS), first unit u32. */
export const STATE_HEADER_BYTES = 16;

export function writeStateHeader(view, type, scene, count, send, time, first) {
  view.setUint8(0, type);
  view.setUint8(1, scene);
  view.setUint16(2, count, true);
  view.setUint32(4, send, true);
  view.setInt32(8, time, true);
  view.setUint32(12, first, true);
}

/** @returns {{ type: number, scene: number, count: number, send: number, time: number, first: number }} */
export function readStateHeader(view) {
  return {
    type: view.getUint8(0),
    scene: view.getUint8(1),
    count: view.getUint16(2, true),
    send: view.getUint32(4, true),
    time: view.getInt32(8, true),
    first: view.getUint32(12, true),
  };
}

/**
 * A packet's time is the host's clock in eighths of a ms (an i32: 74 hours) from when the client's channel opened: the
 * vsync that the frame which moved its units began on.
 */
export const TIMES_A_MS = 8;
