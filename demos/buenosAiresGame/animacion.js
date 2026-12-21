// What an .lpc character with a weapon plays: a small state machine of poses, and the action each pose is with each
// weapon. The same for the player and for anyone with a gun (the police, later).
//
//   pose        with a gun (pistol, ak47, m16, shotgun)        with nothing in its hands
//   IDLE        <gun>_walk held on its first frame              idle
//   WALK        <gun>_walk                                      walk
//   RUN         <gun>_run                                       run
//   AIM         <gun>_aim (standing, the button held)           idle
//   AIM_WALK    <gun>_aim_walk (moving, aiming)                 walk
//   SHOOT       <gun>_shoot (standing, firing)                  idle
//   THROW       throw, once                                     throw, once
//   PUNCH       -                                               jab or cross, once (the fists)
//
// The poses move as a person would: a shot is from AIM; after the last shot it stays aiming a moment (AIM_HOLD_MS)
// before it lowers the gun and walks or stands again; a throw is played to its end before anything else. When the
// characters get actions of their own for standing with a gun or raising it (characters.lpc, being exported again),
// they go in this table and nothing else changes.

const { LpcAnimComponent } = WEED;

export const POSE = { IDLE: 0, WALK: 1, RUN: 2, AIM: 3, AIM_WALK: 4, SHOOT: 5, THROW: 6, RAISE: 7, LOWER: 8, PUNCH: 9 };

/** After the button is let go, it keeps aiming this long (ms). */
export const AIM_HOLD_MS = 450;
/** A throw shows this long (ms) before the next pose. */
export const THROW_MS = 660;
const THROW_ACTION = 'throw';
/** A punch shows this long (ms); the two punches, one after the other. */
export const PUNCH_MS = 380;
export const PUNCHES = Object.freeze(['jab', 'cross']);

/** The action of `pose` with `gun` (an LPC weapon prefix, or '' for empty hands), and whether it is held still. */
export function actionOf(gun, pose, out) {
  out.hold = false;
  out.loop = true;
  if (pose === POSE.THROW) {
    out.action = THROW_ACTION;
    out.loop = false;
    return out;
  }
  if (pose === POSE.PUNCH) {
    out.action = PUNCHES[0];
    out.loop = false;
    return out;
  }
  if (!gun) {
    out.action = pose === POSE.RUN ? 'run' : pose === POSE.WALK || pose === POSE.AIM_WALK ? 'walk' : 'idle';
    return out;
  }
  switch (pose) {
    case POSE.IDLE: out.action = `${gun}_walk`; out.hold = true; break;
    case POSE.WALK: out.action = `${gun}_walk`; break;
    case POSE.RUN: out.action = `${gun}_run`; break;
    case POSE.AIM: out.action = `${gun}_aim`; break;
    case POSE.AIM_WALK: out.action = `${gun}_aim_walk`; break;
    case POSE.RAISE: out.action = `${gun}_raise`; out.loop = false; break;
    case POSE.LOWER: out.action = `${gun}_lower`; out.loop = false; break;
    default: out.action = `${gun}_shoot`;
  }
  return out;
}

/** Every action the poses play with these weapon prefixes (for a character's atlas). */
export function actionsOf(guns) {
  const out = { action: '', hold: false, loop: true };
  const actions = new Set();
  for (const gun of ['', ...guns]) {
    for (const pose of Object.values(POSE)) actions.add(actionOf(gun, pose, out).action);
  }
  for (const punch of PUNCHES) actions.add(punch);
  return [...actions];
}

/**
 * One character's state machine: next() takes what it does this tick and plays the pose that follows. `now` is ms
 * (performance.now()).
 */
export class AnimFsm {
  pose = -1;
  gun = '';
  aimUntil = 0;
  throwUntil = 0;
  punchUntil = 0;
  /** Punches thrown: they take turns (PUNCHES). */
  punches = 0;
  action = '';
  out = { action: '', hold: false, loop: true };

  reset() {
    this.pose = -1;
    this.gun = '';
    this.aimUntil = 0;
    this.throwUntil = 0;
    this.punchUntil = 0;
    this.punches = 0;
    this.action = '';
  }

  /** It punched: the punch plays now (the other hand's after the last). */
  punched(now) {
    this.punchUntil = now + PUNCH_MS;
    this.punches++;
    this.pose = -1; // played again from its first frame, even right after the last one
  }

  /** Whether its gun is up (aiming or shooting): no shot while it raises it. */
  ready() {
    return this.pose === POSE.AIM || this.pose === POSE.AIM_WALK || this.pose === POSE.SHOOT;
  }

  /** It threw: the throw plays now. */
  threw(now) {
    this.throwUntil = now + THROW_MS;
  }

  /**
   * The pose for this tick: `aiming` the button held (`firing` a shot this tick), `moving` and `running` its speed.
   * Plays it on entity `index` when it changes (and holds a still one on its first frame).
   */
  next(index, now, gun, { moving, running, aiming, firing }) {
    let pose;
    if (now < this.throwUntil) pose = POSE.THROW;
    else if (now < this.punchUntil) pose = POSE.PUNCH;
    else {
      if (aiming) this.aimUntil = now + AIM_HOLD_MS;
      const stillAiming = aiming || now < this.aimUntil;
      const wasAiming = this.pose === POSE.AIM || this.pose === POSE.AIM_WALK || this.pose === POSE.SHOOT;
      const playing = this.pose === POSE.RAISE || this.pose === POSE.LOWER;
      const done = playing && LpcAnimComponent.currentFrame(index) >= LpcAnimComponent.frameCount(index) - 1;
      if (gun && stillAiming) {
        // From the gun held low, it raises it first (its raise plays out); then it aims and shoots.
        if (gun === this.gun && (wasAiming || (this.pose === POSE.RAISE && done))) pose = moving ? POSE.AIM_WALK : firing || aiming ? POSE.SHOOT : POSE.AIM;
        else pose = POSE.RAISE;
      } else if (gun && gun === this.gun && (wasAiming || (this.pose === POSE.LOWER && !done))) {
        // Done aiming, it lowers the gun before it walks on.
        pose = POSE.LOWER;
      } else {
        pose = running ? POSE.RUN : moving ? POSE.WALK : POSE.IDLE;
      }
    }
    // The raise and the lower play once to their end: no play again while they last.
    if (pose === this.pose && gun === this.gun) return pose;
    this.pose = pose;
    this.gun = gun;
    const { hold, loop } = actionOf(gun, pose, this.out);
    const action = pose === POSE.PUNCH ? PUNCHES[this.punches % PUNCHES.length] : this.out.action;
    if (action !== this.action || hold || pose === POSE.PUNCH) {
      this.action = action;
      LpcAnimComponent.play(index, action, loop);
    }
    if (hold) LpcAnimComponent.pause(index);
    else LpcAnimComponent.resume(index);
    return pose;
  }
}
