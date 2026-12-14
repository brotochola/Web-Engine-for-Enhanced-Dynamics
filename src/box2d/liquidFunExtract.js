// ESM facade over liquidFunExtractImpl.js (one logic source for importScripts + import).
import './box2dSyncSlotImpl.js';
import './liquidFunExtractImpl.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.LiquidFunExtract;

export const createLiquidFunExtractSab = R.createLiquidFunExtractSab;
export const bindLiquidFunExtractSab = R.bindLiquidFunExtractSab;
export const isLiquidFunExtractBound = R.isLiquidFunExtractBound;
export const liquidFunExtract = R.liquidFunExtract;
export const liquidFunExtractAsync = R.liquidFunExtractAsync;
export const servicePendingLiquidFunExtract = R.servicePendingLiquidFunExtract;
export const servicePendingLiquidFunExtractBurst = R.servicePendingLiquidFunExtractBurst;
export const LIQUIDFUN_EXTRACT_DEFAULT_INDEX_CAP = R.DEFAULT_INDEX_CAP;

onSceneReset(() => bindLiquidFunExtractSab(null));
