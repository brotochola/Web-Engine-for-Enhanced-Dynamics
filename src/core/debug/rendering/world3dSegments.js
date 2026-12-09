// world3dSegments.js — the lines of one layer and colour of the 3D world view, in canvas px, kept in one typed array and
// stroked as one path. The geometry functions (world3dGeometry.js) write into it, so a test reads the lines without a
// canvas, and the renderer pays one beginPath/stroke a buffer, not one a shape.

export class SegmentBuffer {
  /**
   * @param {string} style the stroke colour
   * @param {number} [capacity] segments held before the first growth
   */
  constructor(style, capacity = 256) {
    this.style = style;
    // x0, y0, x1, y1 a segment. Grown only when a frame needs more than any before it, so a steady scene allocates none.
    this.data = new Float32Array(capacity * 4);
    this.count = 0;
  }

  clear() {
    this.count = 0;
  }

  line(x0, y0, x1, y1) {
    if ((this.count + 1) * 4 > this.data.length) this._grow();
    const d = this.data;
    const at = this.count * 4;
    d[at] = x0;
    d[at + 1] = y0;
    d[at + 2] = x1;
    d[at + 3] = y1;
    this.count++;
  }

  _grow() {
    const bigger = new Float32Array(this.data.length * 2);
    bigger.set(this.data);
    this.data = bigger;
  }

  /** One path, one stroke. A buffer with no lines draws nothing, not even a state change. */
  stroke(ctx) {
    const n = this.count;
    if (n === 0) return;
    const d = this.data;
    ctx.strokeStyle = this.style;
    ctx.beginPath();
    for (let at = 0, end = n * 4; at < end; at += 4) {
      ctx.moveTo(d[at], d[at + 1]);
      ctx.lineTo(d[at + 2], d[at + 3]);
    }
    ctx.stroke();
  }
}
