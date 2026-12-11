// ScenePanel.js — Scene switching, play/pause and restart controls

import { createPanel, createRow, createStat, createButton, elem } from '../ui/debugDom.js';
import { sceneParams } from '../../sceneParams.js';
import { AtlasSection } from './atlasSection.js';
import { CameraSection } from './cameraSection.js';
import { DebugPanel } from '../ui/debugPanel.js';

function sceneEntryIsActive(scene, entry) {
  if (!scene) return false;
  if (entry.class && scene.constructor === entry.class) return true;
  if (entry.url && scene.sceneScriptUrl) {
    return scene.sceneScriptUrl.includes(entry.url) || entry.url.includes(scene.sceneScriptUrl);
  }
  return false;
}

async function loadRegisteredScene(gameEngine, entry) {
  if (entry.url) {
    await gameEngine.loadScene(entry.url, { export: entry.export });
    entry.class = gameEngine.currentScene && gameEngine.currentScene.constructor;
    return;
  }
  if (entry.class) {
    await gameEngine.loadScene(entry.class);
    return;
  }
  if (typeof entry.load === 'function') {
    entry.class = await entry.load();
    await gameEngine.loadScene(entry.class);
    return;
  }
  throw new Error(`registerScenes: "${entry.name}" needs url, class, or load()`);
}

export class ScenePanel extends DebugPanel {
  constructor(debugUI) {
    super(debugUI);
    // DBG-9: the camera's read-out, controls and projection.
    this.camera = new CameraSection(debugUI);
    this.atlas = new AtlasSection(debugUI);
  }

  // ------- DOM creation -------

  create() {
    this.panel = createPanel();

    this.elements.sceneSwitchContainer = createRow('gap:8px');
    this.panel.appendChild(this.elements.sceneSwitchContainer);

    // Play / Pause controls
    const controlsRow = createRow('margin-top:8px;gap:8px');

    controlsRow.appendChild(createStat('Controls:'));

    this.elements.pauseBtn = createButton('⏸ Pause', '', () => {
      if (this.debugUI.gameEngine) {
        this.debugUI.gameEngine.pause();
        this._updatePlayPauseState();
      }
    });
    controlsRow.appendChild(this.elements.pauseBtn);

    this.elements.resumeBtn = createButton('▶ Play', '', () => {
      if (this.debugUI.gameEngine) {
        this.debugUI.gameEngine.resume();
        this._updatePlayPauseState();
      }
    });
    controlsRow.appendChild(this.elements.resumeBtn);

    // Restart: the scene loads again, fresh, with the data it was loaded with
    this.elements.restartBtn = createButton('↻ Restart', '', () => this._restartScene());
    controlsRow.appendChild(this.elements.restartBtn);

    this.panel.appendChild(controlsRow);
    this.panel.appendChild(this.atlas.create());
    this.panel.appendChild(this.camera.create());
    return this.panel;
  }

  // ------- lifecycle -------

  attach() {
    this.updateSceneList();
    this.atlas.attach();
    this.camera.attach();
  }

  update() {
    this._updatePlayPauseState();
    this.camera.update();
  }

  // ------- scene list -------

  updateSceneList() {
    const container = this.elements.sceneSwitchContainer;
    if (!container) return;

    container.innerHTML = '';
    container.appendChild(createStat('Scene:'));

    const registeredScenes = this.debugUI.registeredScenes;
    const scene = this.debugUI.scene;

    for (const sceneConfig of registeredScenes) {
      const btn = elem('button', 'debug-ui-btn scene-btn', sceneConfig.name);
      if (sceneEntryIsActive(scene, sceneConfig)) {
        btn.classList.add('active');
      }
      btn.onclick = async () => {
        if (!this.debugUI.gameEngine) return;
        if (sceneEntryIsActive(this.debugUI.scene, sceneConfig)) return;
        await loadRegisteredScene(this.debugUI.gameEngine, sceneConfig);
      };
      container.appendChild(btn);
    }

    this._updatePlayPauseState();
  }

  // ------- internal -------

  async _restartScene() {
    const gameEngine = this.debugUI.gameEngine;
    const scene = this.debugUI.scene;
    if (!gameEngine || !scene) return;
    await gameEngine.loadScene(scene.constructor, {
      data: scene.data,
      params: sceneParams(),
      scriptUrl: scene.sceneScriptUrl || undefined,
    });
  }

  _updatePlayPauseState() {
    const isPaused = this.debugUI.scene?.state?.pause;
    if (this.elements.pauseBtn) this.elements.pauseBtn.classList.toggle('active', isPaused);
    if (this.elements.resumeBtn) this.elements.resumeBtn.classList.toggle('active', !isPaused);
  }
}
