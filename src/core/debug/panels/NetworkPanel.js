// NetworkPanel.js — Multiplayer connection status and host/join controls

import { createPanel, createRow, createStat, createButton } from '../ui/DebugDOM.js';
import { NETWORK_STATS } from '../../../workers/workers-utils.js';

export class NetworkPanel {
  constructor(debugUI) {
    this.debugUI = debugUI;
    this.elements = {};
    this.panel = null;
    this._lastError = null;
    this._busy = false;
    this._peerUnsubs = [];
  }

  // ------- DOM creation -------

  create() {
    this.panel = createPanel();

    this.elements.notConfigured = createStat('Network not configured (no config.network on GameEngine)');
    this.elements.notConfigured.style.display = 'none';
    this.panel.appendChild(this.elements.notConfigured);

    this.elements.actionsRow = createRow('gap:8px;flex-wrap:wrap;align-items:center');

    this.elements.roomInput = document.createElement('input');
    this.elements.roomInput.type = 'text';
    this.elements.roomInput.placeholder = 'Room code (optional on host)';
    this.elements.roomInput.className = 'debug-ui-input';
    this.elements.roomInput.style.cssText = 'flex:1;min-width:120px;padding:4px 8px;background:rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.25);border-radius:4px;color:#fff;font-family:monospace;font-size:12px';
    this.elements.actionsRow.appendChild(this.elements.roomInput);

    this.elements.hostBtn = createButton('Host room', '', () => this._host());
    this.elements.joinBtn = createButton('Join room', '', () => this._join());
    this.elements.disconnectBtn = createButton('Disconnect', '', () => this._disconnect());

    this.elements.actionsRow.appendChild(this.elements.hostBtn);
    this.elements.actionsRow.appendChild(this.elements.joinBtn);
    this.elements.actionsRow.appendChild(this.elements.disconnectBtn);
    this.panel.appendChild(this.elements.actionsRow);

    this.elements.status = document.createElement('div');
    this.elements.status.style.cssText = 'margin-top:8px;padding:8px;background:rgba(0,0,0,0.35);border-radius:4px;font-family:monospace;font-size:12px;white-space:pre-wrap;line-height:1.4;color:rgba(255,255,255,0.9)';
    this.elements.status.textContent = 'not connected';
    this.panel.appendChild(this.elements.status);

    this.elements.bandwidthTitle = createStat('Bandwidth');
    this.elements.bandwidthTitle.style.cssText = 'display:none;margin-top:12px;margin-bottom:4px;font-weight:bold';
    this.panel.appendChild(this.elements.bandwidthTitle);

    this.elements.bandwidth = document.createElement('div');
    this.elements.bandwidth.style.cssText = 'display:none;padding:8px;background:rgba(0,0,0,0.35);border-radius:4px;font-family:monospace;font-size:12px;white-space:pre-wrap;line-height:1.4;color:rgba(255,255,255,0.85)';
    this.panel.appendChild(this.elements.bandwidth);

    this.elements.peersTitle = createStat('Peers');
    this.elements.peersTitle.style.cssText = 'display:block;margin-top:12px;margin-bottom:4px;font-weight:bold';
    this.panel.appendChild(this.elements.peersTitle);

    this.elements.peersList = document.createElement('div');
    this.elements.peersList.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-height:160px;overflow-y:auto;font-family:monospace;font-size:11px';
    this.panel.appendChild(this.elements.peersList);

    return this.panel;
  }

  // ------- lifecycle -------

  attach() {
    this._wirePeerCallbacks();
    this._updateConfiguredState();
    this.update();
  }

  update() {
    this._updateConfiguredState();
    this._refreshStatus();
    this._refreshBandwidth();
    this._refreshPeersList();
  }

  // ------- actions -------

  async _host() {
    const network = this._network();
    const engine = this.debugUI.gameEngine;
    if (!network || !engine || this._busy) return;

    const roomCode = this.elements.roomInput.value.trim() || undefined;
    this._busy = true;
    this._setButtonsEnabled(false);
    this._lastError = null;
    this._setStatus('hosting...');

    try {
      const roomId = await network.host(roomCode);
      engine._installNetworkMessageRouter();
      this.elements.roomInput.value = roomId;
      this._wirePeerCallbacks();
      this._setStatus(this._formatStatus(network));
    } catch (err) {
      this._lastError = err.message;
      this._setStatus(`host error:\n${err.message}`);
      console.error(err);
    } finally {
      this._busy = false;
      this._setButtonsEnabled(true);
      this.update();
    }
  }

  async _join() {
    const network = this._network();
    const engine = this.debugUI.gameEngine;
    if (!network || !engine || this._busy) return;

    const roomId = this.elements.roomInput.value.trim();
    if (!roomId) {
      this._lastError = 'Enter a room code to join';
      this._setStatus(this._formatStatus(network));
      return;
    }

    this._busy = true;
    this._setButtonsEnabled(false);
    this._lastError = null;
    this._setStatus(`joining ${roomId}...`);

    try {
      await network.join(roomId);
      engine._installNetworkMessageRouter();
      this._wirePeerCallbacks();
      this._setStatus(this._formatStatus(network));
    } catch (err) {
      this._lastError = err.message;
      this._setStatus(`join error:\n${err.message}`);
      console.error(err);
    } finally {
      this._busy = false;
      this._setButtonsEnabled(true);
      this.update();
    }
  }

  async _disconnect() {
    const network = this._network();
    if (!network || this._busy) return;

    this._busy = true;
    this._setButtonsEnabled(false);
    try {
      await network.destroy();
      this._lastError = null;
      this._setStatus('not connected');
    } catch (err) {
      this._lastError = err.message;
      this._setStatus(`disconnect error:\n${err.message}`);
      console.error(err);
    } finally {
      this._busy = false;
      this._setButtonsEnabled(true);
      this.update();
    }
  }

  // ------- display -------

  _network() {
    return this.debugUI.gameEngine?.network ?? null;
  }

  _updateConfiguredState() {
    const configured = !!this._network();
    const showActions = configured;

    this.elements.notConfigured.style.display = configured ? 'none' : 'block';
    this.elements.actionsRow.style.display = showActions ? '' : 'none';
    this.elements.status.style.display = configured ? '' : 'none';
    this.elements.peersList.style.display = configured ? '' : 'none';
    this.elements.peersTitle.style.display = configured ? '' : 'none';
  }

  _refreshStatus() {
    const network = this._network();
    if (!network) return;
    if (this._busy) return;
    this._setStatus(this._formatStatus(network));
  }

  _formatStatus(network) {
    if (this._lastError && !network.role) {
      return `error:\n${this._lastError}`;
    }

    if (!network.role) {
      return this._lastError ? `not connected\n\n${this._lastError}` : 'not connected';
    }

    const roleLabel = network.isHost ? 'HOST' : 'CLIENT';
    const lines = [
      roleLabel,
      `room: ${network.roomId ?? '—'}`,
      `id:   ${network.myId}`,
      `peers: ${network.peers.size}`,
    ];

    if (this._lastError) lines.push('', `note: ${this._lastError}`);

    return lines.join('\n');
  }

  _setStatus(text) {
    if (this.elements.status) this.elements.status.textContent = text;
  }

  _refreshBandwidth() {
    const view = this.debugUI.stats?.workerStatViews?.network;
    const bwEl = this.elements.bandwidth;
    const titleEl = this.elements.bandwidthTitle;
    if (!bwEl || !titleEl) return;

    if (!view) {
      bwEl.style.display    = 'none';
      titleEl.style.display = 'none';
      return;
    }

    bwEl.style.display    = '';
    titleEl.style.display = '';

    const fps       = view[NETWORK_STATS.FPS];
    const fastBytes = view[NETWORK_STATS.FAST_BYTES_PER_FRAME];
    const fastPkts  = view[NETWORK_STATS.FAST_PACKETS_PER_FRAME];
    const relPkts   = view[NETWORK_STATS.RELIABLE_PACKETS_PER_FRAME];
    const peers     = view[NETWORK_STATS.PEER_COUNT];
    const bpe       = view[NETWORK_STATS.BYTES_PER_ENTITY];

    const kbPerFrame = (fastBytes / 1024).toFixed(1);
    const kbPerSec   = ((fastBytes * fps) / 1024).toFixed(0);
    const role       = this._network()?.isHost ? 'sent' : 'received';

    bwEl.textContent =
      `FPS:      ${fps.toFixed(1)}\n` +
      `Fast:     ${kbPerFrame} KB/f · ${kbPerSec} KB/s (${role})\n` +
      `          ${fastPkts | 0} pkts/f\n` +
      `Reliable: ${relPkts | 0} events/f\n` +
      `Payload:  ${bpe | 0} bytes/entity\n` +
      `Peers:    ${peers | 0}`;
  }

  _refreshPeersList() {
    const network = this._network();
    const list = this.elements.peersList;
    if (!network || !list) return;

    if (!network.role || network.peers.size === 0) {
      list.innerHTML = '<span style="color:rgba(255,255,255,0.45)">—</span>';
      return;
    }

    const rows = [];
    for (const [peerId, peer] of network.peers) {
      const pcState = peer.pc?.connectionState ?? '—';
      const rel = peer.reliableDc?.readyState ?? '—';
      const fast = peer.fastDc?.readyState ?? '—';
      rows.push(
        `<div style="padding:4px 6px;background:rgba(0,0,0,0.25);border-radius:3px">` +
        `<div>${peerId}</div>` +
        `<div style="color:rgba(255,255,255,0.6)">pc: ${pcState} · reliable: ${rel} · fast: ${fast}</div>` +
        `</div>`
      );
    }
    list.innerHTML = rows.join('');
  }

  _setButtonsEnabled(enabled) {
    const on = enabled && !this._busy;
    for (const btn of [this.elements.hostBtn, this.elements.joinBtn, this.elements.disconnectBtn]) {
      if (btn) btn.disabled = !on;
    }
    if (this.elements.roomInput) this.elements.roomInput.disabled = !on;
  }

  _wirePeerCallbacks() {
    this._clearPeerCallbacks();
    const network = this._network();
    if (!network) return;

    this._peerUnsubs.push(
      network.onPeerConnected(() => this.update()),
      network.onPeerDisconnected(() => this.update()),
    );
  }

  _clearPeerCallbacks() {
    for (const unsub of this._peerUnsubs) unsub();
    this._peerUnsubs = [];
  }
}
