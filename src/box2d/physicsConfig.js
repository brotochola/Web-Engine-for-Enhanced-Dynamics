// ESM facade over physicsConfigImpl.js (one logic source for importScripts + import).
import './physicsConfigImpl.js';

const C = globalThis.WeedPhysicsConfig;

export const BOX2D_MAX_WORKERS = C.BOX2D_MAX_WORKERS;
export const PHYSICS_SIM_DEFAULTS = C.PHYSICS_SIM_DEFAULTS;
export const defaultContactRingCapacity = C.defaultContactRingCapacity;
export const defaultQueryRingCapacity = C.defaultQueryRingCapacity;
export const physicsWorkerCount = C.physicsWorkerCount;
export const stepSpinPays = C.stepSpinPays;
export const stepSpinSetting = C.stepSpinSetting;
export const validatePhysicsConfig = C.validatePhysicsConfig;
