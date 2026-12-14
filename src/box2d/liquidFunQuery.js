// ESM facade over liquidFunQueryImpl.js (one logic source for importScripts + import).
import './box2dSyncSlotImpl.js';
import './liquidFunQueryImpl.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.LiquidFunQuery;

export const createLiquidFunQuerySab = R.createLiquidFunQuerySab;
export const bindLiquidFunQuerySab = R.bindLiquidFunQuerySab;
export const isLiquidFunQueryBound = R.isLiquidFunQueryBound;
export const liquidFunQueryAABB = R.liquidFunQueryAABB;
export const liquidFunQueryAABBAsync = R.liquidFunQueryAABBAsync;
export const liquidFunRayCast = R.liquidFunRayCast;
export const liquidFunRayCastAsync = R.liquidFunRayCastAsync;
export const servicePendingLiquidFunQuery = R.servicePendingLiquidFunQuery;
export const servicePendingLiquidFunQueryBurst = R.servicePendingLiquidFunQueryBurst;
export const LIQUIDFUN_QUERY_OP_AABB = R.OP_AABB;
export const LIQUIDFUN_QUERY_OP_RAY = R.OP_RAY;

onSceneReset(() => bindLiquidFunQuerySab(null));
