// wasm/netState.c in JavaScript, one unit at a time and a column a field, with every operation rounded to a float as the
// kernel's is. What the kernel must do to the bit (tests/node/netState.test.js), and the arithmetic to read first.

const f = Math.fround;
const BUCKETS = 31;
const RANK = 31;
const FINE = 32;
const STEADY = f(2.5 / 16129);
const NEAR = 64;
const TURNED = 128;
const NEW = BUCKETS | FINE;
const YOUNG = TURNED | FINE;
const [TOLD, THERE] = [1, 2];
const NOBODY = -4;
const KIND_YOUNG = 8;
const NEAR_MOST = 120;
const PI = f(Math.PI);
const TURN = f(2 * Math.PI);
const SHORTEST = 480;
const MOVES = 1;
const TURNS = 2;
const TURN_MARK = 5;
const AGE_MOST = 31;
const UNSEEN_MARKS = 8;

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

/** Blocks of four entities as a column a field: { [prefix + field]: a typed array }. */
export function columnsOf(blocks, fields, n, whole, prefix = '') {
  const out = {};
  const ints = new Int32Array(blocks.buffer, blocks.byteOffset, blocks.length);
  fields.forEach((field, f) => {
    const column = whole.includes(field) ? new Int32Array(n) : new Float32Array(n);
    const from = whole.includes(field) ? ints : blocks;
    for (let e = 0; e < n; e++) column[e] = from[(e >> 2) * 4 * fields.length + f * 4 + (e & 3)];
    out[prefix + field] = column;
  });
  return out;
}

/** A position as far as it is told: past an eighth of the world outside it, the edge. */
const within = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** `h`: the pose (x, y, c, s, life, active), keep (its x and y), sent (NET_SENT_FIELDS), mark, known. How many units have one. */
export function measure(h, args, from, to, now, acked) {
  const nearX = f(args.nearStepX * NEAR_MOST);
  const nearY = f(args.nearStepY * NEAR_MOST);
  const hiX = f(args.originX + f(args.stepX * 65535));
  const hiY = f(args.originY + f(args.stepY * 65535));
  let count = 0;
  for (let i = from; i < to; i++) {
    h.mark[i] = 0;
    // A stretch of four with nobody in it is passed over; else a dead one's place is kept too, and never read.
    if (h.active[i] === 0) continue;
    h.keepX[i] = h.x[i];
    h.keepY[i] = h.y[i];
    const seen = (h.life[i] | 1) << 2;
    const told = h.sentkey[i] === (seen | TOLD);
    let m = 0;
    if (!told && h.sentkey[i] !== (seen | THERE)) {
      m = NEW;
      if (h.sentkey[i] !== seen) {
        h.sentkey[i] = seen;
        h.sentat[i] = now;
      }
    } else {
      const since = (now - h.sentat[i]) | 0;
      const dt = f(f(since) * 0.125);
      const ex = f(within(h.x[i], args.originX, hiX) - f(h.sentx[i] + f(h.sentvx[i] * dt)));
      const ey = f(within(h.y[i], args.originY, hiY) - f(h.senty[i] + f(h.sentvy[i] * dt)));
      const off2 = f(f(ex * ex) + f(ey * ey));
      const view = h.x[i] >= args.viewLeft && h.x[i] <= args.viewRight && h.y[i] >= args.viewTop && h.y[i] <= args.viewBottom;
      const ratio = f(off2 * (view ? args.invTol2 : args.invOutTol2));
      if (ratio > 1) m = Math.max(1, bucketOf(ratio) - (view ? 0 : UNSEEN_MARKS));
      const turns = view && f(f(h.c[i] * h.sentc[i]) + f(h.s[i] * h.sents[i])) < args.cosTol;
      if (turns && m < TURN_MARK) m = TURN_MARK;
      if (m !== 0) {
        m = Math.min(m + Math.max(0, Math.min(AGE_MOST, since >> 11)), BUCKETS - 1);
        if (turns || told) m |= TURNED;
        if (told) m |= FINE;
        else if (h.sentat[i] <= acked && Math.abs(ex) <= nearX && Math.abs(ey) <= nearY) {
          m |= NEAR;
          const speed = f(Math.abs(h.sentvx[i]) + Math.abs(h.sentvy[i]));
          if (!turns && off2 <= f(f(speed * f(args.maxSpeed * STEADY)) * f(dt * dt))) m |= FINE;
        }
      }
    }
    h.mark[i] = m;
    if (m !== 0) count++;
  }
  return count;
}

export function rank(h, from, to) {
  const histogram = new Uint32Array(BUCKETS);
  for (let i = from; i < to; i++) if (h.mark[i] !== 0) histogram[(h.mark[i] & RANK) - 1]++;
  return histogram;
}

function speedStep(v, invMax, speeds) {
  const share = f(Math.abs(v) * invMax);
  const q = nearest(f(f(Math.sqrt(share < 1 ? share : 1)) * speeds));
  return v < 0 ? -q : q;
}
const speedOf = (q, unit) => (q < 0 ? -f(f(q * q) * unit) : f(f(q * q) * unit));
function placeOf(v, origin, inverse, most) {
  const q = nearest(f(f(v - origin) * inverse));
  return q >= 0 ? Math.min(q, most) : 0;
}
/** The near steps of a unit on a path told: at x, v px a ms, `ms` ago. What both pages say it is at. */
const stepsOf = (x, v, ms, origin, inverse) => nearest(f(f(f(x + f(v * ms)) - origin) * inverse));
const directionByte = (c, s) => nearest(Math.atan2(s, c) * (256 / 6.283185307179586476925)) & 255;
const directionOf = (q) => f(f((q << 24) >> 24) * f(TURN / 256));

/** A unit's record after its place, into `out`, and what the client has of it from then on. */
function record(h, args, e, now, out, turned, near, fine) {
  const speeds = fine ? 2047 : 127;
  const [invX, invY] = near ? [args.invNearX, args.invNearY] : [args.invStepX, args.invStepY];
  const [stepX, stepY] = near ? [args.nearStepX, args.nearStepY] : [args.stepX, args.stepY];
  const [mostX, mostY] = near ? [args.nearMostX, args.nearMostY] : [65535, 65535];
  const invMax = f(1 / args.maxSpeed);
  const unit = f(args.maxSpeed / (speeds * speeds));
  let vx = 0;
  let vy = 0;
  if ((h.sentkey[e] & 3) !== 0 || h.sentat[e] !== now) {
    vx = f(f(h.keepX[e] - h.keptX[e]) * args.invDt);
    vy = f(f(h.keepY[e] - h.keptY[e]) * args.invDt);
    const most = f(args.maxSpeed * 2);
    if (!(f(f(vx * vx) + f(vy * vy)) <= f(most * most))) vx = vy = 0;
  }
  const qx = placeOf(h.keepX[e], args.originX, invX, mostX);
  const qy = placeOf(h.keepY[e], args.originY, invY, mostY);
  if (qx === 0 || qx === mostX) vx = 0;
  if (qy === 0 || qy === mostY) vy = 0;
  const qvx = speedStep(vx, invMax, speeds);
  const qvy = speedStep(vy, invMax, speeds);
  if (near) {
    const ms = f(f((now - h.sentat[e]) | 0) * 0.125);
    const hasX = stepsOf(h.sentx[e], h.sentvx[e], ms, args.originX, invX);
    const hasY = stepsOf(h.senty[e], h.sentvy[e], ms, args.originY, invY);
    out.push((qx - hasX) & 255, (qy - hasY) & 255);
  } else {
    out.push(qx & 255, qx >> 8, qy & 255, qy >> 8);
  }
  if (fine) out.push(qvx & 255, ((qvx >> 8) & 15) | ((qvy & 15) << 4), (qvy >> 4) & 255);
  else out.push(qvx & 255, qvy & 255);
  h.sentx[e] = f(args.originX + f(qx * stepX));
  h.senty[e] = f(args.originY + f(qy * stepY));
  h.sentvx[e] = speedOf(qvx, unit);
  h.sentvy[e] = speedOf(qvy, unit);
  h.sentat[e] = now;
  if (turned) {
    const q = directionByte(h.c[e], h.s[e]);
    out.push(q);
    h.sentc[e] = Math.cos(directionOf(q));
    h.sents[e] = Math.sin(directionOf(q));
  }
  h.mark[e] = 0;
}

function place(out, jump) {
  if (jump < 255) out.push(jump);
  else out.push(255, jump & 255, (jump >> 8) & 255, (jump >> 16) & 255);
}

/** @returns {{ next: number, count: number, first: number, bytes: number[], quota: number }} */
export function pack(h, args, from, to, now, room, least, kind, quota) {
  const young = kind === KIND_YOUNG;
  const turned = young ? 1 : kind & 1;
  const near = (kind >> 1) & 1;
  const fine = (kind >> 2) & 1;
  const flags = young ? YOUNG : (turned ? TURNED : 0) | (near ? NEAR : 0) | (fine ? FINE : 0);
  const out = [];
  let count = 0;
  let first = 0;
  let last = 0;
  let e = from;
  for (; e < to; e++) {
    const m = h.mark[e];
    if (m === 0 || (m & ~RANK) !== flags) continue;
    const rank = m & RANK;
    if (rank < least || (rank === least && quota <= 0)) continue;
    if (out.length + 14 > room) break;
    if (rank === least) quota--;
    if (count === 0) first = e;
    place(out, count === 0 ? 0 : e - last);
    last = e;
    count++;
    record(h, args, e, now, out, turned, near, fine);
  }
  return { next: e, count, first, bytes: out, quota };
}

/** The units the client knows nothing of. */
export function fresh(h, from, to) {
  const out = [];
  for (let e = from; e < to; e++) if (h.mark[e] === NEW) out.push(e);
  return out;
}

/** @returns {number[]} the bytes of `list`'s units, told */
export function tell(h, args, list, now) {
  const out = [];
  list.forEach((e, k) => {
    place(out, k === 0 ? 0 : e - list[k - 1]);
    record(h, args, e, now, out, 1, 0, 0);
    h.sentkey[e] |= TOLD;
    h.known[e] = 1;
  });
  return out;
}

/** @returns {{ next: number, count: number, first: number, bytes: number[] }} */
export function gone(h, from, to, room) {
  const out = [];
  let count = 0;
  let first = 0;
  let last = 0;
  let e = from;
  for (; e < to; e++) {
    if (h.known[e] !== 1 || h.active[e] === 1) continue;
    if (out.length + 6 > room) break;
    if (count === 0) first = e;
    place(out, count === 0 ? 0 : e - last);
    last = e;
    count++;
    const life = h.sentkey[e] >>> 2;
    out.push(life & 255, (life >> 8) & 255);
    h.sentkey[e] = NOBODY;
    h.known[e] = 0;
  }
  return { next: e, count, first, bytes: out };
}

function way(now, t0, te) {
  const span = te - t0;
  if (span <= 0 || now >= te) return 1;
  if (now <= t0) return 0;
  return f(f(now - t0) / f(span));
}
const halfTurn = (a) => (a > PI ? f(a - TURN) : a < -PI ? f(a + TURN) : a);

/** @returns {number} the units taken, or -1 */
export function unpack(c, args, bytes, first, count, kind, seq, then, now, entities) {
  const turned = kind === KIND_YOUNG ? 1 : kind & 1;
  const near = (kind >> 1) & 1;
  const fine = (kind >> 2) & 1;
  const unit = f(args.maxSpeed / (fine ? 2047 * 2047 : 16129));
  const size = (near ? 4 : 6) + turned + fine;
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
    let u = at;
    at += size;
    if (c.seq[e] !== 0 && ((seq - c.seq[e]) | 0) <= 0) continue;
    let x;
    let y;
    if (near) {
      if (c.seq[e] === 0) return -1;
      const ms = f(f((then - c.tb[e]) | 0) * 0.125);
      const qx = stepsOf(c.bx[e], c.bvx[e], ms, args.originX, args.invNearX) + ((bytes[u] << 24) >> 24);
      const qy = stepsOf(c.by[e], c.bvy[e], ms, args.originY, args.invNearY) + ((bytes[u + 1] << 24) >> 24);
      x = f(args.originX + f(f(qx) * args.nearStepX));
      y = f(args.originY + f(f(qy) * args.nearStepY));
      u += 2;
    } else {
      x = f(args.originX + f((bytes[u] | (bytes[u + 1] << 8)) * args.stepX));
      y = f(args.originY + f((bytes[u + 2] | (bytes[u + 3] << 8)) * args.stepY));
      u += 4;
    }
    const both = bytes[u] | (bytes[u + 1] << 8) | (bytes[u + 2] << 16);
    const vx = speedOf(fine ? (both << 20) >> 20 : (bytes[u] << 24) >> 24, unit);
    const vy = speedOf(fine ? (both << 8) >> 20 : (bytes[u + 1] << 24) >> 24, unit);
    const w = way(now, c.t0[e], c.te[e]);
    if (c.seq[e] === 0) {
      c.ax[e] = x;
      c.ay[e] = y;
      c.avx[e] = vx;
      c.avy[e] = vy;
      c.t0[e] = c.te[e] = then;
      c.aRot[e] = turned ? directionOf(bytes[u + 2]) : c.rotation[e];
      c.dRot[e] = 0;
      if (turned) c.state[e] |= TURNS;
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
      const jumps = f(f(jx * jx) + f(jy * jy)) > args.snap2;
      c.ax[e] = jumps ? x : px;
      c.ay[e] = jumps ? y : py;
      c.avx[e] = jumps ? vx : pvx;
      c.avy[e] = jumps ? vy : pvy;
      c.t0[e] = now;
      c.te[e] = jumps ? now : then - now > SHORTEST ? then : now + SHORTEST;
      if (turned || (c.state[e] & TURNS) !== 0) {
        const angle = halfTurn(f(c.aRot[e] + f(c.dRot[e] * w)));
        const to = turned ? directionOf(bytes[u + 2]) : halfTurn(f(c.aRot[e] + c.dRot[e]));
        c.aRot[e] = angle;
        c.dRot[e] = halfTurn(f(to - angle));
        c.state[e] |= TURNS;
      }
    }
    c.bx[e] = x;
    c.by[e] = y;
    c.bvx[e] = vx;
    c.bvy[e] = vy;
    c.tb[e] = then;
    c.seq[e] = seq;
    c.state[e] |= MOVES;
    c.bodyVx[e] = f(vx * 1000);
    c.bodyVy[e] = f(vy * 1000);
    c.bodySpeed[e] = f(f(Math.sqrt(f(f(vx * vx) + f(vy * vy)))) * 1000);
    taken++;
  }
  return taken;
}

/** @returns {number} the units that move */
export function pose(c, from, to, now) {
  let count = 0;
  for (let e = from; e < to; e++) {
    if (c.active[e] === 0 || c.state[e] === 0) continue;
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
    if ((c.state[e] & MOVES) !== 0) {
      c.x[e] = px;
      c.y[e] = py;
      c.moved[e] = 1;
      count++;
    }
    if (w >= 1 && c.bvx[e] === 0 && c.bvy[e] === 0) c.state[e] &= ~MOVES;
    if ((c.state[e] & TURNS) === 0) continue;
    const a = halfTurn(f(c.aRot[e] + f(c.dRot[e] * w)));
    if (w >= 1) {
      c.aRot[e] = a;
      c.dRot[e] = 0;
      c.state[e] &= ~TURNS;
    }
    c.rotation[e] = a;
    c.rotC[e] = Math.cos(a);
    c.rotS[e] = Math.sin(a);
    c.turned[e] = 1;
  }
  return count;
}
