// ESM facade over liquidFunUserDataListImpl.js (one logic source for importScripts + import).
import './liquidFunUserDataListImpl.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.LiquidFunUserDataList;

export const createLiquidFunUserDataListSab = R.createLiquidFunUserDataListSab;
export const bindLiquidFunUserDataListSab = R.bindLiquidFunUserDataListSab;
export const isLiquidFunUserDataListBound = R.isLiquidFunUserDataListBound;
export const writeLiquidFunUserDataAdd = R.writeAdd;
export const writeLiquidFunUserDataSet = R.writeSet;
export const applyLiquidFunUserDataList = R.applyLiquidFunUserDataList;
export const LIQUIDFUN_USER_DATA_LIST_DEFAULT_INDEX_CAP = R.DEFAULT_INDEX_CAP;

onSceneReset(() => bindLiquidFunUserDataListSab(null));
