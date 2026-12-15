// DX-GPUDECALS: the scene decalSnapshotParity.mjs compares. The still decal floor of decalCaptureScene.js (a seeded burst
// of Decal.stamp calls over the whole world); with `?saveLoad=1` it saves the game once the burst is done and loads the
// save back, which remounts the scene: the new one stamps nothing, so what it draws is what the save carried through the
// Pixi worker's readback and upload. Without the knob it is the still floor itself.
import { DecalCaptureScene } from '../stressScenes/decalCaptureScene.js';
import { DecalCaptureDriver } from '../stressScenes/decals/decalCaptureDriver.js';

const { Camera } = WEED;

function query(name, fallback) {
  const raw = new URLSearchParams(globalThis.location?.search || '').get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

/** The burst is 12 ticks of the default 128 stamps; this long after the scene starts, it is over and drawn. */
const SAVE_AFTER_MS = query('saveAfterMs', 3000);
const SLOT = 'decalSnapshotParity';

export class DecalSnapshotParityScene extends DecalCaptureScene {
  create() {
    // A load brings the floor with it: the burst must not stamp over it again.
    if (!this._restorePayload) DecalCaptureDriver.spawn({ seed: 0xdeca1 });
    Camera.centerOn(this.config.worldWidth * 0.5, this.config.worldHeight * 0.5);
    Camera.setZoom(query('zoom', 0.6));
    if (query('saveLoad', 0) === 1 && !this._restorePayload) {
      setTimeout(async () => {
        try {
          await this.saveGame(SLOT);
          await this.loadGame(SLOT);
        } catch (err) {
          console.error('decalSnapshotParity: the save or the load failed', err);
        }
      }, SAVE_AFTER_MS);
    }
  }

  onLoadGame(payload) {
    // The save held the floor: without tiles the comparison would show a bare floor against a stamped one, and say why here.
    if (!(payload.decals?.tiles?.length > 0)) console.error('decalSnapshotParity: the save holds no decal tiles');
  }
}
