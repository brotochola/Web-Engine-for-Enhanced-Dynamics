// ESM facade over box2dContactRingImpl.js
import './box2dContactRingImpl.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.Box2dContactRing;

export const BOX2D_CONTACT_KIND = R.BOX2D_CONTACT_KIND;
export const BOX2D_CONTACT_HEADER_I32 = R.BOX2D_CONTACT_HEADER_I32;
export const BOX2D_CONTACT_STRIDE_I32 = R.BOX2D_CONTACT_STRIDE_I32;
export const BOX2D_CONTACT_DEFAULT_CAPACITY = R.BOX2D_CONTACT_DEFAULT_CAPACITY;
export const createContactRingSab = R.createContactRingSab;
export const bindContactRing = R.bindContactRing;
export const isContactRingBound = R.isContactRingBound;
export const publishContactEvent = R.publishContactEvent;
export const drainContactRing = R.drainContactRing;
export const getContactRingOverflow = R.getContactRingOverflow;
export const initialContactCursor = R.initialContactCursor;

// N-666: the scene ends, and its ring's views go with it.
onSceneReset(() => bindContactRing(null));
