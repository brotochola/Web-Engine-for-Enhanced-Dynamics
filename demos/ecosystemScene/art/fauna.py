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
W, H = 56, 44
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


FOOT = (28, 38)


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


def fox_side(pose):
    p = Picture()
    gx, gy = FOOT
    run = isinstance(pose, int)
    phase = pose * np.pi / 2 if run else 0
    lift = [0, 2, 1, 2][pose] if run else 0
    y = gy - lift
    wag = np.sin(phase) * 2 if run else 0
    # The tail, with its white tip.
    p.ball(gx - 17, y - 11 + wag * 0.6, 7.4, 3.2, -10 if run else 24)
    p.ball(gx - 22.5, y - (10.4 if run else 13) + wag, 2.8, 2.3, 0, (WHITE, WHITE, LIGHT), line=False)
    swing = lambda k: np.sin(phase + k) * 5.5 if run else 0
    legs = [(-7.5, 0.4), (6.5, np.pi + 0.4)], [(-5.5, np.pi * 0.35), (8.5, np.pi * 1.35)]
    for x, k in legs[0]:
        s = swing(k)
        p.limb(gx + x, y - 8, gx + x + s, gy - 0.8 - max(0, np.cos(phase + k)) * (2.4 if run else 0), 2.8, DARK, (70, 62, 66))
    p.ball(gx, y - 10.6, 11.2, 4.9, -3 if not run else [-4, 2, 4, -2][pose])
    for x, k in legs[1]:
        s = swing(k)
        p.limb(gx + x, y - 8, gx + x + s, gy - 0.4 - max(0, np.cos(phase + k)) * (2.4 if run else 0), 3, MID, (70, 62, 66))
    low = 8 if pose == 'eat' else 0
    hx, hy = gx + 13.5, y - 15.5 + low
    p.ball(gx + 10, y - 12.4 + low * 0.35, 4.6, 4.4, 40)
    p.point(hx - 2.4, hy - 2.6, 4.4, 5.6, -0.8, DARK, (60, 52, 58))
    p.ball(hx, hy, 5, 4.2)
    p.point(hx + 0.8, hy - 2.8, 4.6, 6, -0.4, MID, (60, 52, 58))
    p.ball(hx + 5, hy + 1.6, 3.6, 1.7, 10, (WHITE, LIGHT, WHITE))
    p.dot(hx + 8, hy + 1.2)
    p.dot(hx + 8, hy + 2.2)
    p.dot(hx + 2, hy - 0.6)
    p.shadow(gx, gy, 14, 2.4)
    return p.img


def fox_front(pose, behind=False):
    p = Picture()
    gx, gy = FOOT
    run = isinstance(pose, int)
    phase = pose * np.pi / 2 if run else 0
    lift = [0, 2, 0, 2][pose] if run else 0
    y = gy - lift
    step = np.sin(phase) * 2.2 if run else 0
    for s in (-1, 1):
        p.limb(gx + s * 3.6, y - 8, gx + s * 3.6, gy - 0.6 - max(0, s * step), 3, MID, (70, 62, 66))
    if behind:
        p.point(gx - 3, y - 19.5, 4.4, 5.6, -0.6, MID, (60, 52, 58))
        p.point(gx + 3, y - 19.5, 4.4, 5.6, 0.6, MID, (60, 52, 58))
        p.ball(gx, y - 17.6, 5, 4)
        p.ball(gx, y - 10.4, 5.8, 6)
        p.ball(gx + step * 0.8, y - 7, 3, 6.4, step * 4)
        p.ball(gx + step * 1.2, y - 2.6, 2.4, 2.6, 0, (WHITE, WHITE, LIGHT), line=False)
    else:
        p.ball(gx, y - 10.4, 5.6, 6)
        p.ball(gx, y - 8.4, 3, 4, 0, (WHITE, WHITE, LIGHT), line=False)
        low = 7 if pose == 'eat' else 0
        hy = y - 16.5 + low
        p.point(gx - 3.4, hy - 2.2, 4.8, 6, -0.8, MID, (60, 52, 58))
        p.point(gx + 3.4, hy - 2.2, 4.8, 6, 0.8, MID, (60, 52, 58))
        p.ball(gx, hy, 5.8, 4.4)
        p.ball(gx, hy + 2.4, 2.8, 2.2, 0, (WHITE, WHITE, LIGHT), line=False)
        for s in (-1, 1):
            p.dot(gx + s * 2.8, hy - 0.4)
        p.dot(gx, hy + 3)
        p.dot(gx - 1, hy + 2.6)
        p.dot(gx + 1, hy + 2.6)
    p.shadow(gx, gy, 8.5, 2.3)
    return p.img


def dead(img):
    """On its side: the still one, flattened and with its feet out."""
    import cv2
    ys, xs = np.nonzero(img[..., 3] > 100)
    top, low = ys.min(), ys.max() + 1
    cut = img[top:low, xs.min():xs.max() + 1]
    flat = cv2.resize(cut[::-1], (cut.shape[1], int(cut.shape[0] * 0.62)), interpolation=cv2.INTER_NEAREST)
    out = np.zeros_like(img)
    y0 = FOOT[1] + 2 - flat.shape[0]
    out[y0:y0 + flat.shape[0], xs.min():xs.max() + 1] = flat
    return out


frames = {}
for name, side, front in [('rabbit', rabbit_side, rabbit_front), ('fox', fox_side, fox_front)]:
    for view, picture in [('Side', side), ('Down', front), ('Up', lambda pose: front(pose, True))]:
        frames[f'{name}Still{view}'] = (picture('still'), FOOT)
        frames[f'{name}Eat{view}-0'] = (picture('eat'), FOOT)
        frames[f'{name}Eat{view}-1'] = (picture('still'), FOOT)
        for k in range(4):
            frames[f'{name}Go{view}-{k}'] = (picture(k), FOOT)
    frames[f'{name}Dead'] = (dead(side('still')), FOOT)
print(sheet.save(frames, os.path.join(HERE, '../img'), 'fauna', 512))
