/**
 * DX-AUTOQUALITY: where renderer.autoQuality has the quality, for a game to read on any thread (to show it, or to spawn
 * less at the lower levels). The renderer writes it (RendererControl's words); the settings are the scene's config
 * (Scene.config.renderer.autoQuality, autoQualityMinFps, renderScale).
 */

import { RendererControl } from './rendererControl.js';

export class AutoQuality {
  /**
   * The quality level the renderer draws at: 0 as the scene is configured, up to maxLevel, each a step down: the light
   * at half its resolution, the light and shadows computed every other frame, the frame at 3/4 and at 1/2 of
   * renderer.renderScale (a scene without lighting has the last two only). 0 with autoQuality off.
   * @returns {number}
   */
  static get level() {
    return RendererControl.qualityLevel;
  }

  /**
   * The lowest quality's level: the steps this scene has (0 until the renderer's first frame).
   * @returns {number}
   */
  static get maxLevel() {
    return RendererControl.qualitySteps;
  }
}
