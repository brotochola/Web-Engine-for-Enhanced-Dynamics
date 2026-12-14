// ESM facade over box2dCastRayAllImpl.js (one logic source for importScripts + import).
import './box2dSyncSlotImpl.js';
import './box2dCastRayAllImpl.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.Box2dCastRayAll;

export const createCastRayAllSab = R.createCastRayAllSab;
export const bindCastRayAllSab = R.bindCastRayAllSab;
export const isCastRayAllBound = R.isCastRayAllBound;
export const box2dCastRayAll = R.box2dCastRayAll;
export const box2dCastRayAllAsync = R.box2dCastRayAllAsync;
export const servicePendingCastRayAll = R.servicePendingCastRayAll;

onSceneReset(() => bindCastRayAllSab(null));
