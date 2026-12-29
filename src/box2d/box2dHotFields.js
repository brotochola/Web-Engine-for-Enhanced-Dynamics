// Bind Transform / RigidBody hot views. Two boot paths, one loop:
//   physics on  — bindBox2dHotFields (HEAP after box2dReady); also vx/vy/ω/sleeping and speed (E-353)
//   physics off — bindWeedPoseFields (Weed SAB at init); pose only, no vel, a speed of 0 (a network client: the host's)
// After bind, Transform.x is a Float32Array. Hot loops do not branch on which SAB.
// Units: px, px/s, rad, rad/s.

import { Transform } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { STATE_CHANNELS } from './box2dConstants.js';
import { bindColumnWriters } from './columnWriters.js';
import { setRotCSFromAngle } from '../util/utils.js';
import { layChannels } from '../util/schemaLayout.js';
import { NET_ROLE, netStateViews } from '../core/network/netStateLayout.js';

export { STATE_CHANNELS };

/**
 * @param {{
 *   sab: SharedArrayBuffer,
 *   channelOffsets: number[],
 *   sleepingByteOffset: number,
 *   bodyCapacity: number,
 *   bornVelocityByteOffset?: number,
 *   columnWriters?: {byteOffset: number, count: number, stride: number},
 * }} payload
 */
export function bindBox2dHotFields(payload) {
  const sab = payload.sab;
  const off = payload.channelOffsets;
  const n = payload.bodyCapacity | 0;
  if (!sab || !off || !(n > 0)) {
    throw new Error('bindBox2dHotFields: invalid payload');
  }

  Transform.x = new Float32Array(sab, off[STATE_CHANNELS.X] << 2, n);
  Transform.y = new Float32Array(sab, off[STATE_CHANNELS.Y] << 2, n);
  Transform.rotation = new Float32Array(
    sab,
    off[STATE_CHANNELS.ROTATION] << 2,
    n,
  );
  Transform.rotC = new Float32Array(sab, off[STATE_CHANNELS.ROT_C] << 2, n);
  Transform.rotS = new Float32Array(sab, off[STATE_CHANNELS.ROT_S] << 2, n);
  RigidBody.vx = new Float32Array(sab, off[STATE_CHANNELS.VX] << 2, n);
  RigidBody.vy = new Float32Array(sab, off[STATE_CHANNELS.VY] << 2, n);
  RigidBody.angularVelocity = new Float32Array(
    sab,
    off[STATE_CHANNELS.ANG_VEL] << 2,
    n,
  );
  // E-353: Box2D writes each body's speed with its velocities (physics.deriveSpeed), so no worker derives it.
  RigidBody.speed = new Float32Array(sab, off[STATE_CHANNELS.SPEED] << 2, n);

  if (payload.sleepingByteOffset >= 0) {
    RigidBody.sleeping = new Uint8Array(sab, payload.sleepingByteOffset, n);
  }
  // N-744: what a spawn leaves physics, and the threads it waits for.
  if (payload.bornVelocityByteOffset > 0) {
    RigidBody._bornVelocity = new Float32Array(sab, payload.bornVelocityByteOffset, n * 3);
  }
  bindColumnWriters(sab, payload.columnWriters);
}

export function isBox2dHotFieldsBound(payload) {
  return !!(payload?.sab && Transform.x?.buffer === payload.sab);
}

/**
 * Weed pose SAB layout when physics.enabled === false: x, y, rotation, rotC, rotS, each a line past the line after the
 * one before (E-691: layChannels; wasmMemoryMap's transformPose region holds the same five).
 */
const WEED_POSE_CHANNEL_COUNT = 5;

/**
 * @param {number} entityCount
 * @param {SharedArrayBuffer | null} [sab] a buffer to place the channels in (a region of the render-queue memory,
 *   W4b), at `byte` (4-aligned); a buffer of their own when null
 */
export function createWeedPosePayload(entityCount, sab = null, byte = 0) {
  const n = entityCount | 0;
  if (!(n > 0)) {
    throw new Error('createWeedPosePayload: entityCount must be > 0');
  }
  const layout = layChannels(n, WEED_POSE_CHANNEL_COUNT, 4);
  return {
    sab: sab || new SharedArrayBuffer(layout.bytes),
    channelOffsets: layout.offsets.map((at) => (byte + at) / 4),
    bodyCapacity: n,
  };
}

export function bindWeedPoseFields(payload) {
  const sab = payload.sab;
  const off = payload.channelOffsets;
  const n = payload.bodyCapacity | 0;
  if (!sab || !off || !(n > 0)) {
    throw new Error('bindWeedPoseFields: invalid payload');
  }
  Transform.x = new Float32Array(sab, off[0] << 2, n);
  Transform.y = new Float32Array(sab, off[1] << 2, n);
  Transform.rotation = new Float32Array(sab, off[2] << 2, n);
  Transform.rotC = new Float32Array(sab, off[3] << 2, n);
  Transform.rotS = new Float32Array(sab, off[4] << 2, n);
  // E-353: without physics no body moves, and RigidBody.speed (Box2D's channel with physics) reads 0.
  RigidBody.speed = new Float32Array(n);
  if (payload.netStateByte > 0) {
    // A network client: its bodies move on the host, whose word on each one's velocity comes with where it is. The same
    // class then reads this.vx, or faces its velocity, on both pages.
    const views = netStateViews(sab, payload.netStateByte, NET_ROLE.CLIENT, n);
    RigidBody.vx = views.bodyVx;
    RigidBody.vy = views.bodyVy;
    RigidBody.speed = views.bodySpeed;
    RigidBody.angularVelocity = views.bodySpin;
    RigidBody.sleeping = views.bodySleeping;
  }
}

export function initWeedPoseDefaults(payload) {
  bindWeedPoseFields(payload);
  Transform.x.fill(0);
  Transform.y.fill(0);
  Transform.rotation.fill(0);
  Transform.rotC.fill(1);
  Transform.rotS.fill(0);
}

/** Keep rotC/rotS coherent when JS writes an angle before the next physics export. */
export function syncRotCSFromAngle(index, angle) {
  if (!Transform.rotC || !Transform.rotS) return;
  setRotCSFromAngle(Transform.rotC, Transform.rotS, index, angle);
}
