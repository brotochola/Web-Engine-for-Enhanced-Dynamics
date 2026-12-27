/**
 * Physics' events one at a time, each a step of its own. The rings take a step's events as one batch
 * (src/util/eventRing.js: open, publish each, close); a test that says who touched whom, event by event, uses these.
 */
import { closeContactBatch, openContactBatch, publishContactEvent } from '../../src/box2d/box2dContactRing.js';
import { closeContactHitBatch, openContactHitBatch, publishContactHit } from '../../src/box2d/box2dContactHitRing.js';
import { closeJointBreakBatch, openJointBreakBatch, publishJointBreak } from '../../src/box2d/box2dJointBreakRing.js';

/** A contact or a sensor that began or ended (`kind`: BOX2D_CONTACT_KIND). */
export function contactStep(kind, a, b, genA, genB) {
  openContactBatch(1);
  publishContactEvent(kind, a, b, genA, genB);
  closeContactBatch();
}

export function hitStep(a, b, genA, genB, px, py, nx, ny, speed) {
  openContactHitBatch(1);
  publishContactHit(a, b, genA, genB, px, py, nx, ny, speed);
  closeContactHitBatch();
}

export function jointBreakStep(joint, a, b, genA, genB, revision) {
  openJointBreakBatch(1);
  publishJointBreak(joint, a, b, genA, genB, revision);
  closeJointBreakBatch();
}
