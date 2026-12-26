# Draws the animals (python3 fauna.py): in greys, for the tint of their coat, with the dark outline of the LPC animals. Each
# from the side (to the right; the scene mirrors it), from the front and from behind: still, on the move, eating, and dead.
import os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '../../onePlantScene/img'))
sys.path.insert(0, HERE)
import draw as one  # noqa: E402
import sheet  # noqa: E402

LINE, DARK, MID, LIGHT, WHITE = (52, 46, 52), (134, 130, 134), (178, 174, 176), (212, 208, 208), (255, 255, 255)
EYE = (24, 20, 28)
W, H = 72, 62
yy, xx = np.mgrid[0:H, 0:W].astype(float)


class Picture:
    def __init__(self):
        self.img = np.zeros((H, W, 4), np.uint8)

    def ball(self, x, y, rx, ry, turn=0, tones=(MID, LIGHT, DARK), line=True):
        """An ellipse, lit from above."""
        a = np.radians(turn)
        dx, dy = xx - x, yy - y
        u = (dx * np.cos(a) + dy * np.sin(a)) / rx
        v = (-dx * np.sin(a) + dy * np.cos(a)) / ry
        mask = u * u + v * v <= 1
        if line:
            one.outlined(self.img, mask, LINE)
        one.put(self.img, mask, tones[0])
        up = (dy + dx * 0.15) / max(rx, ry)
        one.put(self.img, mask & (dy < -0.3 * min(ry, rx)), tones[1])
        one.put(self.img, mask & (dy > 0.45 * min(ry, rx)), tones[2])
        return mask

    def limb(self, x0, y0, x1, y1, thick, tone=MID, foot=None):
        """A leg from (x0, y0) to (x1, y1), and its paw."""
        t = np.clip(((xx - x0) * (x1 - x0) + (yy - y0) * (y1 - y0)) / max(1e-6, (x1 - x0) ** 2 + (y1 - y0) ** 2), 0, 1)
        d = np.hypot(xx - x0 - t * (x1 - x0), yy - y0 - t * (y1 - y0))
        mask = d <= thick / 2
        one.outlined(self.img, mask, LINE)
        one.put(self.img, mask, tone)
        if foot:
            one.put(self.img, mask & (t > 0.72), foot)

    def ear(self, x, y, long, wide, turn, inner=True):
        """From its root, `turn` degrees from straight up, to the right."""
        a = np.radians(turn)
        cx, cy = x + np.sin(a) * long / 2, y - np.cos(a) * long / 2
        self.ball(cx, cy, wide / 2, long / 2, turn, (LIGHT, LIGHT, MID))
        if inner and wide > 2.4:
            along = (xx - cx) * np.sin(a) - (yy - cy) * np.cos(a)
            across = (xx - cx) * np.cos(a) + (yy - cy) * np.sin(a)
            one.put(self.img, (np.abs(across) < 0.6) & (np.abs(along) < long * 0.28), (214, 160, 160))

    def point(self, x, y, wide, tall, lean=0, tone=MID, tip=None):
        """A pointed ear on (x, y)."""
        t = (y - yy) / tall
        mask = (t >= 0) & (t <= 1) & (np.abs(xx - x - lean * t) <= wide / 2 * (1 - t) + 0.3)
        one.outlined(self.img, mask, LINE)
        one.put(self.img, mask, tone)
        if tip:
            one.put(self.img, mask & (t > 0.55), tip)

    def dot(self, x, y, colour=EYE):
        self.img[int(round(y)), int(round(x))] = (*colour, 255)

    def shadow(self, x, y, rx, ry):
        mask = ((xx - x) / rx) ** 2 + ((yy - y) / ry) ** 2 < 1
        self.img[mask & (self.img[..., 3] == 0)] = (30, 24, 34, 80)


FOOT = (36, 54)


def rabbit_side(pose):
    """`pose`: still, eat, or 0 to 3 of a hop."""
    p = Picture()
    gx, gy = FOOT
    lift, stretch, tilt, head = {'still': (0, 0, 0, 0), 'eat': (0, 0, 8, 5), 0: (0, 0.4, -10, 0), 1: (4, 2.4, -14, -1), 2: (6, 3, 0, -1), 3: (2, 1.4, 14, 1)}[pose]
    y = gy - lift
    air = pose in (1, 2, 3)
    p.ball(gx - 9.5 - stretch * 0.6, y - 6.5, 2.6, 2.5, 0, (WHITE, WHITE, LIGHT))
    if air:
        back = {1: -6, 2: -7, 3: 1}[pose]
        front = {1: 3, 2: 7, 3: 5}[pose]
        p.limb(gx - 5, y - 4, gx - 5 + back, y - (0.5 if pose != 2 else 2), 3, LIGHT)
        p.limb(gx + 5 + stretch * 0.4, y - 4, gx + 5 + front, y - (1.5 if pose != 3 else 0), 2.4, LIGHT)
    p.ball(gx, y - 6.2, 8.2 + stretch * 0.7, 5.4 - stretch * 0.3, tilt)
    if not air:
        p.ball(gx - 4.5, y - 4.8, 4.8, 4.6, 0)
        p.ball(gx - 4, y - 0.9, 4, 1.3, 0, (LIGHT, LIGHT, MID))
        p.ball(gx + 6.2, y - 1.2, 2.2, 1.4, 0, (LIGHT, LIGHT, MID))
    hx, hy = gx + 8.2 + stretch * 0.9, y - 11 + head + (0 if not air else np.sin(np.radians(tilt)) * 6)
    ears = {'still': -14, 'eat': -34, 0: -30, 1: -62, 2: -70, 3: -46}[pose]
    p.ear(hx - 1.8, hy - 2.6, 9, 3, ears - 8)
    p.ball(hx, hy, 4.5, 3.9, 14)
    p.ear(hx - 0.4, hy - 2.8, 9.4, 3.2, ears)
    p.dot(hx + 1.6, hy - 0.8)
    p.dot(hx + 1.6, hy - 1.8)
    p.dot(hx + 4, hy + 0.8, (150, 92, 98))
    p.shadow(gx, gy, 10 + stretch, 2.2)
    return p.img


def rabbit_front(pose, behind=False):
    p = Picture()
    gx, gy = FOOT
    lift = {'still': 0, 'eat': 0, 0: 0, 1: 3, 2: 5, 3: 2}[pose]
    y = gy - lift
    air = pose in (1, 2, 3)
    drop = 4 if pose == 'eat' and not behind else 0
    for s in (-1, 1):
        p.ball(gx + s * 4.4, y - (0.9 if not air else -0.5), 2.3, 1.4 if not air else 2, 0, (LIGHT, LIGHT, MID))
    if behind:
        p.ear(gx - 2, y - 14, 9, 3, -10, False)
        p.ear(gx + 2, y - 14, 9, 3, 10, False)
        p.ball(gx, y - 12.4, 4.5, 3.8)
        p.ball(gx, y - 5.8, 6.6, 5.8)
        p.ball(gx, y - 4.2, 2.7, 2.5, 0, (WHITE, WHITE, LIGHT))
    else:
        p.ball(gx, y - 5.4, 6.4, 5.6)
        for s in (-1, 1):
            p.ball(gx + s * 2.2, y - 1 - (2 if air else 0), 1.6, 1.8, 0, (LIGHT, LIGHT, MID))
        hy = y - 11 + drop
        p.ear(gx - 2, hy - 2.4, 9, 3.2, -10)
        p.ear(gx + 2, hy - 2.4, 9, 3.2, 10)
        p.ball(gx, hy, 4.7, 4)
        for s in (-1, 1):
            p.dot(gx + s * 2.4, hy - 0.4)
            p.dot(gx + s * 2.4, hy - 1.4)
        p.dot(gx, hy + 1.4, (150, 92, 98))
    p.shadow(gx, gy, 7.5, 2.1)
    return p.img


HOOF = (62, 54, 60)
HORN = (150, 134, 116)


def beast(pose, view, long=11.2, deep=4.9, legs=8, head=(5, 4.2), neck=5, snout=(3.6, 1.7), pale=WHITE, leg=3, tail='brush', ears='point', sock=(70, 62, 66),
          face=None, wool=False, horns=None, hump=0, gait=5.5):
    """Whoever goes on four legs. `pose`: still, eat, sleep, or 0 to 3 of a run. `view`: Side (to the right), Down or Up."""
    p = Picture()
    gx, gy = FOOT
    run = isinstance(pose, int)
    phase = pose * np.pi / 2 if run else 0
    lift = [0, 2, 1, 2][pose] if run else 0
    asleep = pose == 'sleep'
    if asleep:
        legs = 1.5
    y = gy - lift
    mid = y - legs - deep * 0.55
    skin = face or (MID, LIGHT, DARK)
    limb = face[2] if face else DARK
    coat = (LIGHT, WHITE, MID) if wool else (MID, LIGHT, DARK)
    hw, hh = head

    def crown(x, top, side):
        """Ears, and horns or antlers, on a head whose top is there."""
        if ears == 'point':
            for dx, far in ([(-2.4, True), (0.8, False)] if side else [(-hw * 0.6, False), (hw * 0.6, False)]):
                p.point(x + dx, top + 1.6, hw * 0.9, hh * 1.4, np.sign(dx) * 0.7, skin[2] if far and side else skin[0], (60, 52, 58))
        elif ears == 'round':
            for dx in ([-2.6, 0.6] if side else [-hw * 0.72, hw * 0.72]):
                p.ball(x + dx, top + 1, 2, 2, 0, (skin[0], skin[0], skin[2]))
        else:
            for dx, turn in ([(-2.2, -112)] if side else [(-hw * 0.95, -100), (hw * 0.95, 100)]):
                p.ear(x + dx, top + hh * 0.6, 5.5, 2.4, turn, False)
        if horns == 'goat':
            # Up and back.
            for sx in ([-1.4, 0.8] if side else [-1.7, 1.7]):
                pts = [(x + sx - (6.5 * t * t if side else -np.sign(sx) * 2.6 * t * t), top + 1.2 - 8 * t + 3.4 * t * t) for t in np.linspace(0, 1, 6)]
                for k, (a, b) in enumerate(zip(pts, pts[1:])):
                    p.limb(*a, *b, 2.2 - 0.26 * k, HORN)
        if horns == 'antlers':
            for sx in ([-1.6, 0.6] if side else [-2.2, 2.2]):
                lean = -0.5 if side else np.sign(sx) * 0.55
                pts = [(x + sx + lean * t * 7, top + 0.6 - t * 9) for t in np.linspace(0, 1, 6)]
                for a, b in zip(pts, pts[1:]):
                    p.limb(*a, *b, 1.1, (176, 150, 118))
                out = 1 if side else np.sign(sx)
                p.limb(*pts[2], pts[2][0] + out * 3, pts[2][1] - 2.5, 1, (196, 172, 138))
                p.limb(*pts[4], pts[4][0] + out * 3, pts[4][1] - 2, 1, (196, 172, 138))

    if view == 'Side':
        wag = np.sin(phase) * 2 if run else 0
        if tail == 'brush':
            p.ball(gx - long - 5.8, mid - 0.4 + wag * 0.6, 7.4, 3.2, -10 if run else 24)
            p.ball(gx - long - 11.3, mid + (0.2 if run else -2.4) + wag, 2.8, 2.3, 0, (pale, pale, LIGHT), line=False)
        elif tail == 'long':
            p.ball(gx - long - 4, mid + (0 if run else 2.6) + wag * 0.5, 5.6, 2.2, -8 if run else -52)
        elif tail == 'curl':
            p.limb(gx - long, mid - 2, gx - long - 4, mid - 1 + wag * 0.5, 1.2, DARK)
        else:
            p.ball(gx - long - 0.6, mid - 2, 2.3, 2.1, 0, (WHITE, WHITE, LIGHT) if tail == 'white' else coat)
        swing = lambda k: np.sin(phase + k) * gait if run else 0
        far, near = [(-0.67, 0.4), (0.58, np.pi + 0.4)], [(-0.49, np.pi * 0.35), (0.76, np.pi * 1.35)]
        for x, k in far:
            p.limb(gx + x * long, y - legs, gx + x * long + swing(k), gy - 0.8 - max(0, np.cos(phase + k)) * (2.4 if run else 0), leg - 0.2, limb, sock)
        p.ball(gx, mid, long, deep, -3 if not run else [-4, 2, 4, -2][pose], coat)
        if hump:
            p.ball(gx + long * 0.45, mid - hump, long * 0.5, deep * 0.9, 12, coat)
        if wool:
            for k in range(7):
                a = np.pi * (0.95 + k * 0.17)
                p.ball(gx + np.cos(a) * long * 0.74, mid + np.sin(a) * deep * 0.62, 3.6, 3.2, 0, coat)
            p.ball(gx, mid + 0.8, long * 0.86, deep * 0.72, 0, coat, line=False)
        for x, k in near:
            p.limb(gx + x * long, y - legs, gx + x * long + swing(k), gy - 0.4 - max(0, np.cos(phase + k)) * (2.4 if run else 0), leg, skin[0], sock)
        low = (neck + legs - 0.5) if pose == 'eat' else legs * 0.2 + neck if asleep else 0
        hx, hy = gx + long + 2.3, min(mid - neck + low, gy - hh - 0.5)
        p.ball(gx + long * 0.86, mid - neck * 0.32 + low * 0.35, 4 + neck * 0.12, 3.4 + neck * 0.24, 40, coat)
        if neck > 6:
            p.limb(gx + long * 0.82, mid - 1, hx - 1, hy + 1, 4.6, coat[0])
        crown(hx, hy - hh, True)
        p.ball(hx, hy, hw, hh, 0, skin)
        p.ball(hx + hw, hy + hh * 0.38, *snout, 10, (pale, LIGHT, pale))
        nose = hx + hw + snout[0] - 0.8
        p.dot(nose, hy + hh * 0.28)
        p.dot(nose, hy + hh * 0.28 + 1)
        if horns == 'goat':
            p.limb(hx + hw * 0.8, hy + hh * 0.9, hx + hw * 0.55, hy + hh * 0.9 + 3.4, 1.5, WHITE)
        if horns == 'tusks':
            p.dot(nose - 1.6, hy + hh * 0.38 + 1, WHITE)
            p.dot(nose - 1.6, hy + hh * 0.38, WHITE)
        if not asleep:
            p.dot(hx + hw * 0.4, hy - hh * 0.15)
        else:
            p.dot(hx + hw * 0.3, hy + 0.4)
            p.dot(hx + hw * 0.3 + 1, hy + 0.4)
        p.shadow(gx, gy, long * 1.25, 2.4)
        return p.img

    step = np.sin(phase) * 2.2 if run else 0
    wide = deep * 1.12 + (1.4 if wool else 0)
    tall = deep * 1.22
    for s in (-1, 1):
        p.limb(gx + s * wide * 0.62, y - legs, gx + s * wide * 0.62, gy - 0.6 - max(0, s * step), leg, skin[0], sock)
    middle = y - legs * 0.72 - tall * 0.6
    if view == 'Up':
        hy = middle - neck * 0.75 - hh * 0.5
        if neck > 6:
            p.limb(gx, middle, gx, hy, 5, coat[0])
        crown(gx, hy - hh * 0.9, False)
        p.ball(gx, hy, hw, hh, 0, skin)
        p.ball(gx, middle, wide, tall, 0, coat)
        if tail in ('brush', 'long'):
            p.ball(gx + step * 0.8, middle + 3, 2.6, 6, step * 4)
            if tail == 'brush':
                p.ball(gx + step * 1.2, middle + 7.4, 2.3, 2.4, 0, (pale, pale, LIGHT), line=False)
        else:
            p.ball(gx, middle - 0.6, 2.2, 2.4, 0, (WHITE, WHITE, LIGHT) if tail == 'white' else coat)
    else:
        p.ball(gx, middle, wide, tall, 0, coat)
        if not wool and pale is WHITE:
            p.ball(gx, middle + 2, wide * 0.52, tall * 0.62, 0, (pale, pale, LIGHT), line=False)
        low = neck * 0.75 + legs * 0.5 if pose == 'eat' else 0
        hy = min(middle - neck * 0.8 - hh * 0.3 + low, gy - hh)
        if neck > 6 and pose != 'eat':
            p.limb(gx, middle, gx, hy, 5, coat[0])
        crown(gx, hy - hh * 0.7, False)
        p.ball(gx, hy, hw * 1.08, hh * 1.05, 0, skin)
        p.ball(gx, hy + hh * 0.55, snout[1] * 1.5, snout[1] * 1.25, 0, (pale, pale, LIGHT), line=pale is not WHITE)
        if horns == 'goat':
            p.limb(gx, hy + hh * 1.1, gx, hy + hh * 1.1 + 3, 1.6, WHITE)
        for s in (-1, 1):
            p.dot(gx + s * hw * 0.5, hy - hh * 0.12)
            if horns == 'tusks':
                p.dot(gx + s * 2, hy + hh * 0.75, WHITE)
        p.dot(gx, hy + hh * 0.7)
        p.dot(gx - 1, hy + hh * 0.6)
        p.dot(gx + 1, hy + hh * 0.6)
    p.shadow(gx, gy, wide * 1.4, 2.3)
    return p.img


BEASTS = {
    'fox': dict(),
    'sheep': dict(long=9.4, deep=6.4, legs=6, head=(3.8, 3.6), neck=3, snout=(2.4, 1.8), pale=(104, 96, 98), leg=2.6, tail='stub', ears='hang', sock=(50, 44, 48),
                  face=((92, 86, 88), (112, 104, 106), (72, 66, 70)), wool=True, gait=4),
    'deer': dict(long=10.4, deep=5, legs=11.5, head=(4, 3.4), neck=9, snout=(3, 1.7), pale=LIGHT, leg=2.3, tail='white', ears='hang', sock=HOOF, horns='antlers', gait=6.5),
    'boar': dict(long=11, deep=6.2, legs=6, head=(5, 4.6), neck=2, snout=(4.4, 2.2), pale=DARK, leg=2.8, tail='curl', ears='point', sock=HOOF, horns='tusks', hump=1.6, gait=4.6),
    'wolf': dict(long=11.8, deep=5.2, legs=9.4, head=(5, 4.2), neck=4.6, snout=(4.2, 1.9), pale=LIGHT, leg=2.8, tail='long', ears='point', sock=DARK, gait=6.5),
    'goat': dict(long=9.8, deep=5.4, legs=7.6, head=(4, 3.6), neck=5.6, snout=(3, 1.8), pale=LIGHT, leg=2.5, tail='stub', ears='hang', sock=HOOF, horns='goat', gait=5),
    'bear': dict(long=13, deep=8, legs=6.6, head=(5.8, 5.2), neck=3.4, snout=(3.8, 2.5), pale=LIGHT, leg=4.6, tail='stub', ears='round', sock=(84, 76, 80), hump=2, gait=4.6),
}


def thrush(pose, view):
    """`pose`: still, eat, or 0 to 3 of its flight, up off its shadow."""
    p = Picture()
    gx, gy = FOOT
    flies = isinstance(pose, int)
    y = gy - (19 + [0, 1.5, 0, -1][pose] if flies else 0)
    beak = (236, 176, 60)
    wing = [-62, -8, 40, 4][pose] if flies else 0
    if view == 'Side':
        if not flies:
            for x in (-0.5, 1.5):
                p.limb(gx + x, y - 3, gx + x, y, 1, (150, 104, 70))
        dip = 24 if pose == 'eat' else 0
        p.ball(gx - 7.4, y - 5.4 + dip * -0.06, 4.4, 1.5, -14 + dip * 0.8, (DARK, MID, DARK))
        p.ball(gx, y - 5.8, 5.4, 3.7, -14 + dip)
        p.ball(gx + 1.4, y - 4.6, 3.4, 2.2, -10 + dip, (WHITE, WHITE, LIGHT), line=False)
        hx, hy = (gx + 5, y - 5) if pose == 'eat' else (gx + 4.4, y - 9.6)
        p.point(hx + 4, hy + 0.6 + (2 if pose == 'eat' else 0), 3, 2.4, 1.6 if pose != 'eat' else 0.6, beak)
        p.ball(hx, hy, 3, 2.8)
        p.dot(hx + 1, hy - 0.4)
        if flies:
            p.ball(gx - 1.5, y - 7 + np.sign(wing) * -0 + (4 if wing > 20 else -4 if wing < -20 else 0), 3, 6.4 if abs(wing) > 20 else 2.4, wing * 0.3, (DARK, MID, DARK))
        else:
            p.ball(gx - 1.6, y - 5.8, 3.8, 2.1, -8 + dip, (DARK, MID, DARK))
    else:
        up = view == 'Up'
        if not flies:
            for s in (-1, 1):
                p.limb(gx + s * 1.6, y - 3, gx + s * 1.6, y, 1, (150, 104, 70))
        if flies:
            for s in (-1, 1):
                p.ball(gx + s * 7.4, y - 6 + wing * 0.055, 5.8, 2.2, s * wing * 0.5, (DARK, MID, DARK))
        if up:
            p.ball(gx, y - 9.8, 2.9, 2.7)
            p.ball(gx, y - 5.6, 3.9, 4)
            p.ball(gx, y - 2.4, 1.6, 3, 0, (DARK, MID, DARK))
        else:
            drop = 3 if pose == 'eat' else 0
            p.ball(gx, y - 5.4, 3.9, 4)
            p.ball(gx, y - 4.4, 2.5, 2.8, 0, (WHITE, WHITE, LIGHT), line=False)
            p.ball(gx, y - 9.8 + drop, 3, 2.8)
            p.dot(gx - 1.6, y - 10.4 + drop)
            p.dot(gx + 1.6, y - 10.4 + drop)
            p.dot(gx, y - 9 + drop, beak)
            p.dot(gx, y - 8 + drop, beak)
    p.shadow(gx, gy, 4.6, 1.4)
    return p.img


def duck(pose, view):
    """`pose`: still, eat, 0 to 3 of its walk, or swim0 to swim3: then the water is up to its breast."""
    p = Picture()
    gx, gy = FOOT
    swims = isinstance(pose, str) and pose.startswith('swim')
    walks = isinstance(pose, int)
    step = np.sin(pose * np.pi / 2) * 2.4 if walks else 0
    y = gy + (2.6 + [0, 0.5, 0.8, 0.5][int(pose[4:])] if swims else 0)
    bill, foot = (232, 160, 54), (222, 132, 48)
    if swims:
        k = int(pose[4:])
        for wide in (11.5 + k * 1.3, 8):
            ring = np.abs(np.hypot((xx - gx) / wide, (yy - gy + 1.4) / (wide * 0.27)) - 1) < 0.09
            p.img[ring] = (206, 234, 236, 190)
    if view == 'Side':
        if not swims:
            for x, s in ((-1.4, -1), (1.4, 1)):
                p.limb(gx + x, y - 3.4, gx + x + s * step, y - 0.6, 1.2, foot)
                p.limb(gx + x + s * step, y - 0.5, gx + x + s * step + 2.2, y - 0.4, 1.2, foot)
        p.point(gx - 7.4, y - 5.6, 4.4, 4.2, -2.4, DARK)
        p.ball(gx, y - 6.2, 8, 4.4, -4)
        p.ball(gx + 4, y - 5.6, 4, 3.6, 0, (LIGHT, WHITE, MID), line=False)
        p.ball(gx - 1.4, y - 7, 5.2, 2.7, -6, (DARK, MID, DARK))
        hx, hy = (gx + 9.4, y - 5.4) if pose == 'eat' else (gx + 6.6, y - 13)
        p.limb(gx + 5.6, y - 7.6, hx - 0.6, hy + 1.4, 3.4, LIGHT)
        p.limb(hx + 2.6, hy + 0.9 + (1.6 if pose == 'eat' else 0), hx + 5.6, hy + 1.4 + (2.4 if pose == 'eat' else 0), 2, bill)
        p.ball(hx, hy, 3.3, 3)
        p.dot(hx + 1.2, hy - 0.5)
    else:
        up = view == 'Up'
        if not swims:
            for s in (-1, 1):
                p.limb(gx + s * 2, y - 3, gx + s * 2, y - 0.4 - max(0, s * step * 0.7), 1.4, foot)
        low = 5 if pose == 'eat' and not up else 0
        head = lambda: (p.ball(gx, y - 13.4 + low, 3.2, 3), None)
        if up:
            head()
        p.ball(gx, y - 6.2, 5.6, 4.8)
        for s in (-1, 1):
            p.ball(gx + s * 4, y - 6.4, 1.9, 3.7, s * -8, (DARK, MID, DARK))
        if up:
            p.point(gx, y - 3.2, 3.6, 3.4, 0, DARK)
        else:
            p.ball(gx, y - 5.6, 3.3, 3.4, 0, (LIGHT, WHITE, MID), line=False)
            p.limb(gx, y - 8, gx, y - 11 + low, 3.2, LIGHT)
            head()
            p.limb(gx - 0.8, y - 11.8 + low, gx + 0.8, y - 11.8 + low, 1.8, bill)
            p.dot(gx - 1.7, y - 14 + low)
            p.dot(gx + 1.7, y - 14 + low)
    if swims:
        # What is under the water is not seen.
        p.img[yy > gy - 0.2] = 0
    else:
        p.shadow(gx, gy, 7, 1.7)
    return p.img


def dead_duck():
    p = Picture()
    gx, gy = FOOT
    y = gy - 3.4
    p.shadow(gx, gy - 0.4, 12, 2.4)
    p.point(gx - 8, y + 2, 4, 3.4, -3, DARK)
    p.ball(gx, y, 8, 3.8)
    p.ball(gx + 1, y - 1.6, 5.6, 1.9, 0, (LIGHT, WHITE, MID), line=False)
    p.ball(gx - 2, gy - 0.9, 6.4, 1.7, 4, (DARK, MID, DARK))
    for x in (-2.4, 0.4):
        p.limb(gx + x, y - 3.4, gx + x - 1, y - 6.4, 1.2, (222, 132, 48))
        p.limb(gx + x - 1, y - 6.6, gx + x + 1.2, y - 7.2, 1.2, (222, 132, 48))
    p.limb(gx + 6, gy - 2.4, gx + 12, gy - 2, 3, LIGHT)
    p.limb(gx + 15, gy - 1.6, gx + 18.4, gy - 1, 1.9, (232, 160, 54))
    p.ball(gx + 13, gy - 2.6, 3.2, 2.7)
    shut(p, gx + 12.6, gy - 3)
    return p.img


def hawk(pose, view):
    """As the thrush: still, eat, or 0 to 3 of its flight. Bigger, with a hooked beak, and it hardly beats its wings."""
    p = Picture()
    gx, gy = FOOT
    flies = isinstance(pose, int)
    y = gy - (25 + [0, 1, 0, -1][pose] if flies else 0)
    beak, talon = (222, 172, 66), (216, 168, 64)
    beat = [-5, -1.5, 3, 0][pose] if flies else 0
    if view == 'Side':
        if not flies:
            for x in (-0.8, 1.8):
                p.limb(gx + x, y - 4, gx + x, y, 1.6, talon)
        dip = 20 if pose == 'eat' else 0
        p.ball(gx - 9.4, y - (6.2 if flies else 4), 5.6, 1.9, -4 if flies else -38 + dip, (DARK, MID, DARK))
        p.ball(gx, y - 7.6, 7.2, 4.2, -4 if flies else -36 + dip)
        p.ball(gx + 2.2, y - 6.4, 4.2, 2.6, -4 if flies else -36 + dip, (WHITE, WHITE, LIGHT), line=False)
        for k in range(3):
            p.dot(gx + 1 + k * 1.8, y - 6 - (k % 2), DARK)
        hx, hy = (gx + 7.4, y - 8.6) if flies else (gx + 7.2, y - 7.4) if pose == 'eat' else (gx + 4.6, y - 14)
        p.ball(hx, hy, 3.5, 3.2)
        p.limb(hx + 2.8, hy + 0.2, hx + 4.4, hy + 0.8, 1.6, beak)
        p.dot(hx + 4.6, hy + 2, (92, 72, 50))
        p.dot(hx + 1.2, hy - 0.6)
        p.dot(hx + 0.2, hy - 1.4, DARK)
        p.dot(hx + 1.2, hy - 1.6, DARK)
        if flies:
            p.ball(gx - 2.4, y - 8.4 + beat, 4.4, 8.4 if abs(beat) > 2 else 4.4, 24 if beat < 0 else -18, (DARK, MID, DARK))
        else:
            p.ball(gx - 2, y - 7.6, 6.2, 2.7, -40 + dip, (DARK, MID, DARK))
    else:
        up = view == 'Up'
        if flies:
            for s in (-1, 1):
                p.ball(gx + s * 8.6, y - 8 + beat * 0.5, 7.4, 3.1, s * beat * 4, (DARK, MID, DARK))
                for k in range(3):
                    p.limb(gx + s * (13.4 + k * 0.6), y - 8.6 + beat + k * 1.9, gx + s * (16.6 + k * 0.2), y - 8.8 + beat * 1.3 + k * 2.2, 1.3, DARK)
        else:
            for s in (-1, 1):
                p.limb(gx + s * 2, y - 4, gx + s * 2, y, 1.6, talon)
        tall = 4.2 if flies else 5.6
        if up:
            p.ball(gx, y - 13.4, 3.3, 3)
            p.ball(gx, y - 7.4, 4.8, tall)
            p.ball(gx, y - 2.6, 2.5, 3.8, 0, (DARK, MID, DARK))
        else:
            drop = 4 if pose == 'eat' else 0
            p.ball(gx, y - 7.4, 4.8, tall)
            p.ball(gx, y - 6.8, 3.2, tall * 0.76, 0, (WHITE, WHITE, LIGHT), line=False)
            for k in range(4):
                p.dot(gx - 1.6 + (k % 2) * 3, y - 8 + k, DARK)
            if not flies:
                for s in (-1, 1):
                    p.ball(gx + s * 4.2, y - 7.4, 1.6, 4.8, s * -6, (DARK, MID, DARK))
            hy = y - 13.6 + drop
            p.ball(gx, hy, 3.5, 3.2)
            p.dot(gx - 1.8, hy - 0.4)
            p.dot(gx + 1.8, hy - 0.4)
            p.limb(gx, hy + 0.8, gx, hy + 1.8, 1.4, beak)
    p.shadow(gx, gy, 7, 1.8)
    return p.img


def dead_hawk():
    p = Picture()
    gx, gy = FOOT
    y = gy - 3
    p.shadow(gx, gy - 0.4, 15, 2.6)
    p.ball(gx - 9.6, y + 1, 5, 1.7, 0, (DARK, MID, DARK))
    p.ball(gx - 3, gy - 1, 10, 2, 5, (DARK, MID, DARK))
    p.ball(gx, y - 0.4, 6.8, 3.4)
    p.ball(gx + 0.4, y - 1.6, 5, 1.9, 0, (WHITE, WHITE, LIGHT), line=False)
    for x in (-2, 1):
        p.limb(gx + x, y - 3.4, gx + x - 0.6, y - 6.8, 1.5, (216, 168, 64))
    p.limb(gx + 10.6, y + 0.4, gx + 12.8, y + 0.6, 1.4, (222, 172, 66))
    p.ball(gx + 8, y, 3.4, 2.8)
    shut(p, gx + 7.6, y - 0.2)
    return p.img


def mouse(pose, view):
    """A ball with a tail and two round ears, close to the ground. Drawn big: the scene makes it small."""
    p = Picture()
    gx, gy = FOOT
    runs = isinstance(pose, int)
    step = np.sin(pose * np.pi / 2) if runs else 0
    y = gy - (abs(step) if runs else 0)
    pink = (224, 164, 160)
    if view == 'Side':
        pts = [(gx - 7 - 11 * t, y - 2.4 + np.sin(t * 5 + step * 1.4) * 1.8 - 2 * t) for t in np.linspace(0, 1, 7)]
        for a, b in zip(pts, pts[1:]):
            p.limb(*a, *b, 1.1, pink)
        for x, s in ((-4, 1), (3.4, -1)):
            p.limb(gx + x, y - 2, gx + x + s * step * 3, gy - 0.5, 1.7, pink)
        p.ball(gx - 1.4, y - 5.4, 7.4, 4.8, -6)
        hx, hy = gx + 6.4, y - (3.8 if pose == 'eat' else 5.6)
        p.ball(hx - 2.6, hy - 3.8, 2.6, 2.8, -14, (DARK, MID, DARK))
        p.ball(hx, hy, 4.6, 3.5, 12)
        p.ball(hx - 1, hy - 3.8, 2.8, 3, -8, (pink, pink, (196, 134, 134)))
        p.dot(hx + 1.6, hy - 0.9)
        p.dot(hx + 1.6, hy + 0.1)
        p.dot(hx + 4.8, hy + 0.9, pink)
        p.dot(hx + 4.8, hy + 1.8, pink)
    else:
        up = view == 'Up'
        for s in (-1, 1):
            p.limb(gx + s * 3, y - 2, gx + s * 3, gy - 0.4 - max(0, s * step) * 1.4, 1.7, pink)
        if up:
            for s in (-1, 1):
                p.ball(gx + s * 3.4, y - 12, 2.7, 2.8, 0, (DARK, MID, DARK))
            p.ball(gx, y - 9.6, 3.9, 3.4)
            p.ball(gx, y - 5.2, 5.6, 5)
            pts = [(gx + np.sin(t * 5 + step) * 2, y - 2.6 + 6.5 * t) for t in np.linspace(0, 1, 6)]
            for a, b in zip(pts, pts[1:]):
                p.limb(*a, *b, 1.1, pink)
        else:
            low = 2 if pose == 'eat' else 0
            p.ball(gx, y - 5.6, 5.6, 5)
            for s in (-1, 1):
                p.ball(gx + s * 4, y - 10.4 + low, 2.9, 3, 0, (pink, pink, (196, 134, 134)))
            p.ball(gx, y - 6.6 + low, 4.2, 3.7)
            for s in (-1, 1):
                p.dot(gx + s * 1.9, y - 7.4 + low)
                p.dot(gx + s * 1.9, y - 6.4 + low)
            p.dot(gx, y - 4.6 + low, pink)
    p.shadow(gx, gy, 7.6, 1.9)
    return p.img


def dead_mouse():
    p = Picture()
    gx, gy = FOOT
    y = gy - 3
    pink = (224, 164, 160)
    p.shadow(gx, gy - 0.4, 10, 2.2)
    p.limb(gx - 7, gy - 1.4, gx - 17, gy - 1, 1.1, pink)
    for x, to in ((-4, -9), (4, 9.6)):
        p.limb(gx + x, gy - 1.2, gx + to, gy - 0.5, 1.6, pink)
    p.ball(gx - 1, y, 7.4, 3.3)
    p.ball(gx + 4.4, y - 3, 2.4, 2, -30, (pink, pink, (196, 134, 134)))
    p.ball(gx + 7.2, y + 0.4, 4.4, 2.8, 6)
    shut(p, gx + 7.4, y - 0.2)
    p.dot(gx + 11.6, y + 1, pink)
    return p.img


def fish(pose, view):
    """Seen from above, through the water: `pose` moves its tail."""
    p = Picture()
    gx, gy = FOOT
    k = pose if isinstance(pose, int) else 0
    wag = np.sin(k * np.pi / 2) * 2.2
    fin = (108, 104, 110)
    if view == 'Side':
        y = gy - 5
        p.point(gx - 10.5, y + 3 + wag * 0.6, 3, 6, 0, fin)
        p.ball(gx - 9.4, y + wag * 0.4, 3.4, 2.4, wag * 6, (fin, MID, DARK), line=False)
        p.point(gx - 0.5, y - 2.4, 5, 3.2, -2, fin)
        p.ball(gx, y, 8.6, 3.7, 0)
        p.ball(gx - 1, y + 1.3, 6.4, 1.8, 0, (LIGHT, WHITE, LIGHT), line=False)
        p.ball(gx + 1.2, y + 1.6, 2.2, 1.1, 24, (fin, fin, DARK), line=False)
        p.dot(gx + 5.4, y - 0.8)
        for x in (-4, -1, 2):
            p.dot(gx + x, y - 1.2, DARK)
    else:
        y = gy - 7
        s = 1 if view == 'Down' else -1
        p.ball(gx + wag * 0.8, y - s * 8, 1.6, 3, wag * 8, (fin, fin, DARK))
        for side in (-1, 1):
            p.ball(gx + side * 3.8, y + s * 1.6, 2.4, 1.2, side * s * 34, (fin, fin, DARK))
        p.ball(gx, y, 3.3, 7)
        p.ball(gx, y, 1.1, 5.4, 0, (DARK, MID, DARK), line=False)
        for side in (-1, 1):
            p.dot(gx + side * 1.8, y + s * 4.6)
    # The water over it.
    p.img[..., 3] = (p.img[..., 3] * 0.74).astype(np.uint8)
    return p.img


def dead_fish():
    """Belly up."""
    p = Picture()
    gx, gy = FOOT
    y = gy - 4
    p.point(gx - 10.5, y + 3, 3, 6, 0, (108, 104, 110))
    p.ball(gx, y, 8.6, 3.4)
    p.ball(gx, y - 1.2, 7, 1.9, 0, (WHITE, WHITE, LIGHT), line=False)
    shut(p, gx + 4.4, y + 0.8)
    return p.img


def shut(p, x, y):
    """An eye that is closed."""
    for dx in (0, 1, 2):
        p.dot(x + dx, y + (1 if dx == 1 else 0))


def dead_beast(long=11.2, deep=4.9, legs=8, head=(5, 4.2), neck=5, snout=(3.6, 1.7), pale=WHITE, leg=3, tail='brush', ears='point', sock=(70, 62, 66),
               face=None, wool=False, horns=None, hump=0, gait=0):
    """Flat on the ground: its hind legs out behind it, its fore legs before it, and its head on them."""
    p = Picture()
    gx, gy = FOOT
    gx -= 1
    skin = face or (MID, LIGHT, DARK)
    coat = (LIGHT, WHITE, MID) if wool else (MID, LIGHT, DARK)
    far = face[2] if face else DARK
    hw, hh = head
    reach = legs * 0.75 + 5
    thin = deep * 0.78
    y = gy - thin
    p.shadow(gx, gy - 0.5, long + reach * 0.8, 3.4)
    hind, fore = gx - long * 0.62, gx + long * 0.66
    p.limb(hind, gy - 3.4, hind - reach * 0.92, gy - 3.6, leg - 0.2, far, sock)
    p.limb(fore, gy - 3.4, fore + reach * 1.12, gy - 3.8, leg - 0.2, far, sock)
    if tail == 'brush':
        p.ball(gx - long - 5.6, gy - 6.4, 7, 2.7, -6)
        p.ball(gx - long - 11, gy - 5.8, 2.6, 2, 0, (pale, pale, LIGHT), line=False)
    elif tail == 'long':
        p.ball(gx - long - 4.6, gy - 6, 5.8, 1.8, -8)
    elif tail == 'curl':
        p.limb(gx - long + 1, y - 0.6, gx - long - 3.4, y + 1, 1.2, DARK)
    else:
        p.ball(gx - long - 0.4, y - 0.8, 2.3, 1.9, 0, (WHITE, WHITE, LIGHT) if tail == 'white' else coat)
    p.ball(gx, y, long, thin, 0, coat)
    if hump:
        p.ball(gx + long * 0.42, y - hump * 0.5, long * 0.5, thin * 0.85, 4, coat)
    if wool:
        for k in range(7):
            a = np.pi * (0.95 + k * 0.17)
            p.ball(gx + np.cos(a) * long * 0.74, y + np.sin(a) * thin * 0.5, 3.6, 2.8, 0, coat)
        p.ball(gx, y + 0.8, long * 0.88, thin * 0.66, 0, coat, line=False)
    p.limb(hind, gy - 1.4, hind - reach, gy - 0.4, leg, skin[0], sock)
    p.limb(fore, gy - 1.4, fore + reach, gy - 0.4, leg, skin[0], sock)
    # Its thigh, over where the leg starts.
    p.ball(hind, y + thin * 0.28, long * 0.3, thin * 0.66, 0, coat)
    hx, hy = gx + long + 2 + neck * 0.45, gy - hh * 0.92 - 0.8
    p.ball(gx + long * 0.86 + neck * 0.16, (y + hy) / 2 + 0.4, 3.8 + neck * 0.3, 3.2, 10, coat)
    if horns == 'antlers':
        for lean in (-0.85, -0.2):
            pts = [(hx - 1 + lean * t * 8, hy - hh + 0.8 - t * 7) for t in np.linspace(0, 1, 6)]
            for a, b in zip(pts, pts[1:]):
                p.limb(*a, *b, 1.1, (176, 150, 118))
            p.limb(*pts[3], pts[3][0] + 3, pts[3][1] - 1.6, 1, (196, 172, 138))
    if horns == 'goat':
        pts = [(hx - 1 - 7 * t, hy - hh + 1 - 4.6 * t + 4 * t * t) for t in np.linspace(0, 1, 6)]
        for k, (a, b) in enumerate(zip(pts, pts[1:])):
            p.limb(*a, *b, 2.2 - 0.26 * k, HORN)
    if ears == 'point':
        p.point(hx - 1.6, hy - hh + 1.6, hw * 0.9, hh * 0.95, -3, skin[0], (60, 52, 58))
    elif ears == 'round':
        p.ball(hx - 2.2, hy - hh + 0.8, 2, 1.8, 0, (skin[0], skin[0], skin[2]))
    else:
        p.ear(hx - 1.6, hy - hh * 0.4, 5, 2.4, -96, False)
    p.ball(hx, hy, hw, hh * 0.92, 0, skin)
    p.ball(hx + hw, hy + hh * 0.42, *snout, 4, (pale, LIGHT, pale))
    p.dot(hx + hw + snout[0] - 0.8, hy + hh * 0.3)
    if horns == 'tusks':
        p.dot(hx + hw + snout[0] - 2.4, hy + hh * 0.42 + 1, WHITE)
    shut(p, hx + hw * 0.1, hy - 0.2)
    return p.img


def dead_rabbit():
    p = Picture()
    gx, gy = FOOT
    y = gy - 3.8
    p.shadow(gx, gy - 0.4, 15, 2.8)
    p.limb(gx - 5, gy - 2.6, gx - 14, gy - 3, 2.6, DARK)
    p.limb(gx + 6, gy - 2.4, gx + 15, gy - 2.8, 2, DARK)
    p.ball(gx - 9, y - 1.4, 2.4, 2.1, 0, (WHITE, WHITE, LIGHT))
    p.ball(gx, y, 8.8, 3.9)
    p.limb(gx - 5, gy - 0.9, gx - 14.6, gy - 0.4, 2.8, LIGHT)
    p.limb(gx + 5, gy - 0.9, gx + 13.4, gy - 0.4, 2.2, LIGHT)
    p.ball(gx - 4.6, y + 0.8, 4, 3)
    hx, hy = gx + 9.6, gy - 4.2
    p.ear(hx - 1.4, hy - 1.6, 9, 2.8, -80)
    p.ball(hx, hy, 4.4, 3.4)
    p.ear(hx - 0.8, hy - 2, 9, 3, -100)
    shut(p, hx + 0.6, hy - 0.2)
    p.dot(hx + 4, hy + 0.8, (150, 92, 98))
    return p.img


def dead_thrush():
    """On its back, with its feet up and its wings out."""
    p = Picture()
    gx, gy = FOOT
    y = gy - 2.6
    p.shadow(gx, gy - 0.4, 8, 2)
    p.ball(gx - 6.6, y + 0.6, 3.8, 1.3, 0, (DARK, MID, DARK))
    p.ball(gx - 1, gy - 0.8, 6, 1.5, 4, (DARK, MID, DARK))
    p.ball(gx, y - 0.6, 5, 2.8)
    p.ball(gx, y - 1.6, 3.8, 1.5, 0, (WHITE, WHITE, LIGHT), line=False)
    for x in (-1.6, 0.8):
        p.limb(gx + x, y - 3, gx + x - 0.6, y - 6.4, 1, (150, 104, 70))
        p.dot(gx + x + 0.4, y - 7, (150, 104, 70))
    hx, hy = gx + 6, y
    p.limb(hx + 2.4, hy - 0.4, hx + 4.8, hy - 1, 1, (236, 176, 60))
    p.ball(hx, hy, 2.8, 2.4)
    shut(p, hx - 0.4, hy)
    return p.img


VIEWS = ('Side', 'Down', 'Up')
ALL = {'rabbit': lambda pose, view: rabbit_side(pose) if view == 'Side' else rabbit_front(pose, view == 'Up'), 'thrush': thrush, 'duck': duck, 'hawk': hawk, 'mouse': mouse, 'fish': fish}
for name, shape in BEASTS.items():
    ALL[name] = lambda pose, view, shape=shape: beast(pose, view, **shape)

frames = {}
for name, picture in ALL.items():
    for view in VIEWS:
        frames[f'{name}Still{view}'] = (picture('still', view), FOOT)
        frames[f'{name}Eat{view}-0'] = (picture('eat', view), FOOT)
        frames[f'{name}Eat{view}-1'] = (picture('still', view), FOOT)
        for k in range(4):
            frames[f'{name}Go{view}-{k}'] = (picture(k, view), FOOT)
    lies = {'rabbit': dead_rabbit, 'thrush': dead_thrush, 'duck': dead_duck, 'hawk': dead_hawk, 'mouse': dead_mouse, 'fish': dead_fish}.get(name) or (lambda: dead_beast(**BEASTS[name]))
    frames[f'{name}Dead'] = (lies(), FOOT)
for view in VIEWS:
    for k in range(4):
        frames[f'duckSwim{view}-{k}'] = (duck(f'swim{k}', view), FOOT)
frames['bearSleep'] = (ALL['bear']('sleep', 'Side'), FOOT)
print(sheet.save(frames, os.path.join(HERE, '../img'), 'fauna', 1024))
