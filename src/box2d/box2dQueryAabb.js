// ESM facade over box2dQueryAabbImpl.js (one logic source for importScripts + import).
import './box2dSyncSlotImpl.js';
import './box2dQueryAabbImpl.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.Box2dQueryAabb;

export const createQueryAabbSab = R.createQueryAabbSab;
export const bindQueryAabbSab = R.bindQueryAabbSab;
export const isQueryAabbBound = R.isQueryAabbBound;
export const box2dQueryAABB = R.box2dQueryAABB;
export const box2dQueryAABBAsync = R.box2dQueryAABBAsync;
export const servicePendingQuery = R.servicePendingQuery;
export const copyQuerySlots = R.copyQuerySlots;
export const armPendingWake = R.armPendingWake;

// The scene ends: its slot's views go with it, and the frame chain's bell its posts rang (box2dSyncSlotImpl.js, which
// this facade loads first; AbstractWorker sets the bell at each init).
onSceneReset(() => {
  bindQueryAabbSab(null);
  globalThis.Box2dSyncSlot.setChainBell(null);
});
