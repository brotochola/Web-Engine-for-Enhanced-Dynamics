// wasm/netState.c in JavaScript, one unit at a time, on the same views (netStateLayout.js), with every operation rounded
// to a float as the kernel's is. What the kernel must do to the bit (tests/node/netState.test.js), and the arithmetic to
// read first.

const f = Math.fround;
const BUCKETS = 32;
const TURNED = 128;
const PI = f(Math.PI);
const TURN = f(2 * Math.PI);
const SHORTEST = 480;
const TURN_MARK = 5;
const AGE_MOST = 31;

const bits = new Uint32Array(1);
const asFloat = new Float32Array(bits.buffer);
/** To the nearest whole number, a half to the even one, as f32.nearest. */
function nearest(v) {
  const r = Math.round(v);
  return Math.abs(v - Math.trunc(v)) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

function bucketOf(ratio) {
  asFloat[0] = ratio;
  const b = (bits[0] >>> 22) - 254;
  return b > BUCKETS - 2 ? BUCKETS - 1 : b + 1;
}

/** A host's columns by the names the kernel's table has, `now` and `prev` one of the two poses each. */
export function hostSide(views, now) {
  const p = 1 - now;
  return {
    ...views,
    nowX: views[`x${now}`], nowY: views[`y${now}`], nowC: views[`c${now}`], nowS: views[`s${now}`],
    nowLife: views[`life${now}`], nowActive: views[`active${now}`],
    prevX: views[`x${p}`], prevY: views[`y${p}`], prevLife: views[`life${p}`], prevActive: views[`active${p}`],
  };
}

/** A position as far as it is told: past an eighth of the world outside it, the edge. */
const within = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function measure(h, args, from, to, now) {
  const hiX = f(args.originX + f(args.stepX * 65535));
  const hiY = f(args.originY + f(args.stepY * 65535));
  for (let i = from; i < to; i++) {
    if (h.nowActive[i] === 0) {
      h.mark[i] = 0;
      h.sentKey[i] = 0;
      continue;
    }
    let m = 0;
    if (h.sentKey[i] !== ((h.nowLife[i] << 1) | 1)) {
      m = BUCKETS | (h.nowC[i] < args.cosTol ? TURNED : 0);
    } else {
      const since = (now - h.sentAt[i]) | 0;
      const dt = f(f(since) * 0.125);
      const ex = f(within(h.nowX[i], args.originX, hiX) - f(h.sentX[i] + f(h.sentVx[i] * dt)));
      const ey = f(within(h.nowY[i], args.originY, hiY) - f(h.sentY[i] + f(h.sentVy[i] * dt)));
      const ratio = f(f(f(ex * ex) + f(ey * ey)) * args.invTol2);
      if (ratio > 1) m = bucketOf(ratio);
      const turns = f(f(h.nowC[i] * h.sentC[i]) + f(h.nowS[i] * h.sentS[i])) < args.cosTol;
      if (turns && m < TURN_MARK) m = TURN_MARK;
      if (m !== 0) {
        m = Math.min(m + Math.max(0, Math.min(AGE_MOST, since >> 11)), BUCKETS - 1);
        if (turns) m |= TURNED;
      }
    }
    h.mark[i] = m;
    if (m !== 0) h.histogram[(m & 127) - 1]++;
  }
}

function speedByte(v, invMax) {
  const share = f(Math.abs(v) * invMax);
  const q = nearest(f(f(Math.sqrt(share < 1 ? share : 1)) * 127));
  return v < 0 ? -q : q;
}
const speedOf = (q, unit) => (q < 0 ? -f(f(q * q) * unit) : f(f(q * q) * unit));
function placeOf(v, origin, inverse) {
  const q = nearest(f(f(v - origin) * inverse));
  return q >= 0 ? Math.min(q, 65535) : 0;
}
const directionByte = (c, s) => nearest(Math.atan2(s, c) * (256 / 6.283185307179586476925)) & 255;
const directionOf = (q) => f(f((q << 24) >> 24) * f(TURN / 256));

/** @returns {{ next: number, count: number, first: number, bytes: number[], quota: number }} */
export function pack(h, args, from, to, now, room, least, turned, quota) {
  const out = [];
  const invMax = f(1 / args.maxSpeed);
  const unit = f(args.maxSpeed / 16129);
  let count = 0;
  let first = 0;
  let last = 0;
  let e = from;
  for (; e < to; e++) {
    const m = h.mark[e];
    if (m === 0 || m >> 7 !== turned) continue;
    const rank = m & 127;
    if (rank < least || (rank === least && quota <= 0)) continue;
    if (out.length + 12 > room) break;
    if (rank === least) quota--;
    const jump = count === 0 ? 0 : e - last;
    if (count === 0) first = e;
    if (jump < 255) out.push(jump);
    else out.push(255, jump & 255, (jump >> 8) & 255, (jump >> 16) & 255);
    last = e;
    count++;
    let vx = 0;
    let vy = 0;
    if (h.prevActive[e] !== 0 && h.prevLife[e] === h.nowLife[e]) {
      vx = f(f(h.nowX[e] - h.prevX[e]) * args.invDt);
      vy = f(f(h.nowY[e] - h.prevY[e]) * args.invDt);
      const most = f(args.maxSpeed * 2);
      if (!(f(f(vx * vx) + f(vy * vy)) <= f(most * most))) vx = vy = 0;
    }
    const qx = placeOf(h.nowX[e], args.originX, args.invStepX);
    const qy = placeOf(h.nowY[e], args.originY, args.invStepY);
    if (qx === 0 || qx === 65535) vx = 0;
    if (qy === 0 || qy === 65535) vy = 0;
    const qvx = speedByte(vx, invMax);
    const qvy = speedByte(vy, invMax);
    out.push(qx & 255, qx >> 8, qy & 255, qy >> 8, qvx & 255, qvy & 255);
    h.sentX[e] = f(args.originX + f(qx * args.stepX));
    h.sentY[e] = f(args.originY + f(qy * args.stepY));
    h.sentVx[e] = speedOf(qvx, unit);
    h.sentVy[e] = speedOf(qvy, unit);
    h.sentAt[e] = now;
    const key = (h.nowLife[e] << 1) | 1;
    if (turned) {
      const q = directionByte(h.nowC[e], h.nowS[e]);
      out.push(q);
      h.sentC[e] = Math.cos(directionOf(q));
      h.sentS[e] = Math.sin(directionOf(q));
    } else if (h.sentKey[e] !== key) {
      h.sentC[e] = 1;
      h.sentS[e] = 0;
    }
    h.sentKey[e] = key;
    h.mark[e] = 0;
  }
  return { next: e, count, first, bytes: out, quota };
}

function way(now, t0, te) {
  const span = te - t0;
  if (span <= 0 || now >= te) return 1;
  if (now <= t0) return 0;
  return f(f(now - t0) / f(span));
}
const halfTurn = (a) => (a > PI ? f(a - TURN) : a < -PI ? f(a + TURN) : a);

/** @returns {number} the units taken, or -1 */
export function unpack(c, args, bytes, first, count, turned, seq, then, now, entities) {
  const unit = f(args.maxSpeed / 16129);
  const size = 6 + turned;
  let at = 0;
  let e = first;
  let taken = 0;
  for (let k = 0; k < count; k++) {
    if (at + 1 > bytes.length) return -1;
    let jump = bytes[at++];
    if (jump === 255) {
      if (at + 3 > bytes.length) return -1;
      jump = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
      at += 3;
    }
    e += jump;
    if (at + size > bytes.length || e >= entities || c.synced[e] === 0) return -1;
    const u = at;
    at += size;
    if (c.seq[e] !== 0 && ((seq - c.seq[e]) | 0) <= 0) continue;
    const x = f(args.originX + f((bytes[u] | (bytes[u + 1] << 8)) * args.stepX));
    const y = f(args.originY + f((bytes[u + 2] | (bytes[u + 3] << 8)) * args.stepY));
    const vx = speedOf((bytes[u + 4] << 24) >> 24, unit);
    const vy = speedOf((bytes[u + 5] << 24) >> 24, unit);
    const w = way(now, c.t0[e], c.te[e]);
    if (c.seq[e] === 0) {
      c.ax[e] = x;
      c.ay[e] = y;
      c.avx[e] = vx;
      c.avy[e] = vy;
      c.t0[e] = c.te[e] = then;
      c.aRot[e] = turned ? directionOf(bytes[u + 6]) : c.rotation[e];
      c.dRot[e] = 0;
      if (turned) c.turning[e] = 1;
    } else {
      const da = f(f(now - c.t0[e]) * 0.125);
      const db = f(f(now - c.tb[e]) * 0.125);
      const qx = f(c.bx[e] + f(c.bvx[e] * db));
      const qy = f(c.by[e] + f(c.bvy[e] * db));
      let px = qx;
      let py = qy;
      let pvx = c.bvx[e];
      let pvy = c.bvy[e];
      if (w < 1) {
        const fx = f(c.ax[e] + f(c.avx[e] * da));
        const fy = f(c.ay[e] + f(c.avy[e] * da));
        const gx = f(qx - fx);
        const gy = f(qy - fy);
        const rate = f(1 / f(f(c.te[e] - c.t0[e]) * 0.125));
        px = f(fx + f(gx * w));
        py = f(fy + f(gy * w));
        pvx = f(f(c.avx[e] + f(f(c.bvx[e] - c.avx[e]) * w)) + f(gx * rate));
        pvy = f(f(c.avy[e] + f(f(c.bvy[e] - c.avy[e]) * w)) + f(gy * rate));
      }
      const dn = f(f(now - then) * 0.125);
      const jx = f(f(x + f(vx * dn)) - px);
      const jy = f(f(y + f(vy * dn)) - py);
      const angle = f(c.aRot[e] + f(c.dRot[e] * w));
      const jumps = f(f(jx * jx) + f(jy * jy)) > args.snap2;
      c.ax[e] = jumps ? x : px;
      c.ay[e] = jumps ? y : py;
      c.avx[e] = jumps ? vx : pvx;
      c.avy[e] = jumps ? vy : pvy;
      c.t0[e] = now;
      c.te[e] = jumps ? now : then - now > SHORTEST ? then : now + SHORTEST;
      const to = turned ? directionOf(bytes[u + 6]) : halfTurn(f(c.aRot[e] + c.dRot[e]));
      c.aRot[e] = halfTurn(angle);
      c.dRot[e] = halfTurn(f(to - c.aRot[e]));
      if (turned) c.turning[e] = 1;
    }
    c.bx[e] = x;
    c.by[e] = y;
    c.bvx[e] = vx;
    c.bvy[e] = vy;
    c.tb[e] = then;
    c.seq[e] = seq;
    c.bodyVx[e] = f(vx * 1000);
    c.bodyVy[e] = f(vy * 1000);
    c.bodySpeed[e] = f(f(Math.sqrt(f(f(vx * vx) + f(vy * vy)))) * 1000);
    taken++;
  }
  return taken;
}

/** @returns {number} the units moved */
export function pose(c, from, to, now) {
  let count = 0;
  for (let e = from; e < to; e++) {
    if (c.active[e] === 0 || c.seq[e] === 0) continue;
    const db = f(f(now - c.tb[e]) * 0.125);
    let px = f(c.bx[e] + f(c.bvx[e] * db));
    let py = f(c.by[e] + f(c.bvy[e] * db));
    const w = way(now, c.t0[e], c.te[e]);
    if (w < 1) {
      const da = f(f(now - c.t0[e]) * 0.125);
      const fx = f(c.ax[e] + f(c.avx[e] * da));
      const fy = f(c.ay[e] + f(c.avy[e] * da));
      px = f(fx + f(f(px - fx) * w));
      py = f(fy + f(f(py - fy) * w));
    }
    if (px !== c.x[e] || py !== c.y[e]) {
      c.x[e] = px;
      c.y[e] = py;
      c.moved[e] = 1;
      count++;
    }
    if (c.turning[e] === 0) continue;
    const a = halfTurn(f(c.aRot[e] + f(c.dRot[e] * w)));
    if (w >= 1) {
      c.aRot[e] = a;
      c.dRot[e] = 0;
      c.turning[e] = 0;
    }
    c.rotation[e] = a;
    c.rotC[e] = Math.cos(a);
    c.rotS[e] = Math.sin(a);
    c.turned[e] = 1;
  }
  return count;
}
