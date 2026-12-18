// The minimap, down on the left (main thread): the barrio round the player, the police near, the mission and the
// garage. The barrio is drawn once, a pixel a navigation cell (32 px): the houses (cells the houses block, once the
// scene has blocked them) dark, the streets (the `calles` flowfield) light, the rest (sidewalks, yards) between. Each
// update draws the piece of it round the player, and the dots on it, every 100 ms with the HUD.

import { PartidaState, partida } from './busqueda.js';
import { MISSION, MisionState, misiones } from './misiones.js';
import { Policia, Patrullero } from './policia.js';
import { CivilState } from './civil.js';

const { NavGrid, RigidBody, Transform } = WEED;

/** The map's size on the page (px) and how much of the world it shows across (px). */
const SIZE = 210;
const SPAN = 2600;
const HOUSE = [38, 36, 40];
const STREET = [150, 150, 146];
const OTHER = [86, 88, 80];

export class Minimapa {
  /** The barrio, a pixel a cell, once the houses block the grid (null until then). */
  base = null;
  cell = 32;
  /** The way the player last moved (radians). */
  angle = -Math.PI / 2;

  constructor() {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    Object.assign(canvas.style, {
      position: 'fixed', left: '12px', bottom: '48px', width: `${SIZE}px`, height: `${SIZE}px`, borderRadius: '50%',
      border: '2px solid rgba(255,255,255,0.55)', background: 'rgba(0,0,0,0.6)', pointerEvents: 'none', zIndex: 10,
    });
    document.body.appendChild(canvas);
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
  }

  /** The barrio's picture, from the navigation grid (once the houses block it). */
  build() {
    const info = NavGrid.getGridInfo?.();
    if (!info || !(info.width > 0)) return;
    const { width, height, cellSize } = info;
    const base = document.createElement('canvas');
    base.width = width;
    base.height = height;
    const context = base.getContext('2d');
    const image = context.createImageData(width, height);
    const data = image.data;
    const way = { x: 0, y: 0 };
    for (let cy = 0; cy < height; cy++) {
      for (let cx = 0; cx < width; cx++) {
        const cellId = cy * width + cx;
        const x = (cx + 0.5) * cellSize;
        const y = (cy + 0.5) * cellSize;
        let color = OTHER;
        if (!NavGrid.isCellWalkable(cellId)) {
          color = HOUSE;
        } else {
          NavGrid.requestVectorFromStaticFlowfield('calles', x, y, way);
          if (way.x !== 0 || way.y !== 0) color = STREET;
        }
        const k = cellId * 4;
        data[k] = color[0];
        data[k + 1] = color[1];
        data[k + 2] = color[2];
        data[k + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    this.base = base;
    this.cell = cellSize;
  }

  /** The piece of the barrio round the player and the dots on it. */
  update() {
    const p = partida();
    if (p < 0 || !this.base) return;
    const player = PartidaState.player[p];
    if (player < 0 || Transform.active[player] !== 1) return;
    const px = Transform.x[player];
    const py = Transform.y[player];
    const context = this.context;
    const scale = SIZE / SPAN;
    context.save();
    context.clearRect(0, 0, SIZE, SIZE);
    context.beginPath();
    context.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
    context.clip();
    context.fillStyle = 'rgb(38,36,40)';
    context.fillRect(0, 0, SIZE, SIZE);
    context.imageSmoothingEnabled = false;
    const cells = SPAN / this.cell;
    context.drawImage(this.base, px / this.cell - cells / 2, py / this.cell - cells / 2, cells, cells, 0, 0, SIZE, SIZE);

    const toMap = (x, y, out) => {
      out.x = SIZE / 2 + (x - px) * scale;
      out.y = SIZE / 2 + (y - py) * scale;
      return out.x > -4 && out.x < SIZE + 4 && out.y > -4 && out.y < SIZE + 4;
    };
    const at = { x: 0, y: 0 };
    // The police near.
    const officer = Policia.entityType;
    const patrol = Patrullero.entityType;
    const types = Transform.entityType;
    for (let i = 0; i < types.length; i++) {
      if (Transform.active[i] !== 1) continue;
      const type = types[i];
      if (type !== officer && type !== patrol) continue;
      if (type === officer && CivilState.dying[i] === 1) continue;
      if (!toMap(Transform.x[i], Transform.y[i], at)) continue;
      context.fillStyle = (Math.floor(performance.now() / 250) + i) % 2 ? '#3d7bff' : '#ff3d3d';
      const r = type === patrol ? 3.5 : 2;
      context.fillRect(at.x - r, at.y - r, r * 2, r * 2);
    }
    // Home, the garage and the mission: at the edge when out of the map.
    this.mark(PartidaState.homeX[p], PartidaState.homeY[p], '#ffffff', 'H', px, py, scale);
    const m = misiones();
    if (m >= 0) {
      this.mark(MisionState.tallerX[m], MisionState.tallerY[m], '#ff9a2a', 'T', px, py, scale);
      const kind = MisionState.kind[m];
      if (kind === MISSION.NONE) {
        this.mark(MisionState.offerX[m], MisionState.offerY[m], '#ffe14a', 'M', px, py, scale);
      } else {
        this.mark(MisionState.goalX[m], MisionState.goalY[m], '#ffe14a', '●', px, py, scale);
        const target = MisionState.target[m];
        if (target >= 0 && target !== player && Transform.active[target] === 1) {
          this.mark(Transform.x[target], Transform.y[target], '#ff3a3a', '●', px, py, scale);
        }
      }
    }
    // The player: a white arrow the way it faces.
    const vx = RigidBody.vx[player];
    const vy = RigidBody.vy[player];
    if (vx * vx + vy * vy > 25) this.angle = Math.atan2(vy, vx);
    context.translate(SIZE / 2, SIZE / 2);
    context.rotate(this.angle);
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.moveTo(7, 0);
    context.lineTo(-5, 4.5);
    context.lineTo(-3, 0);
    context.lineTo(-5, -4.5);
    context.closePath();
    context.fill();
    context.restore();
  }

  /** A place's letter at (x, y), held at the map's edge when out of it. */
  mark(x, y, color, letter, px, py, scale) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    let dx = (x - px) * scale;
    let dy = (y - py) * scale;
    const most = SIZE / 2 - 9;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance > most) {
      dx *= most / distance;
      dy *= most / distance;
    }
    const context = this.context;
    context.font = 'bold 12px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = 'rgba(0,0,0,0.7)';
    context.beginPath();
    context.arc(SIZE / 2 + dx, SIZE / 2 + dy, 7.5, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = color;
    context.fillText(letter, SIZE / 2 + dx, SIZE / 2 + dy + 0.5);
  }

  remove() {
    this.canvas.remove();
  }
}
