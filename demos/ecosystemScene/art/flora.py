# Draws the plants (python3 flora.py, with numpy and opencv), in the palette of the LPC bushes: the species as they grow, and
# their fruits in greys, at five sizes, for the tint of their genes. A fruit's green cap is on its plant's picture, one for
# each number of fruits, and its place is left empty on the fruit's: so a fruit is one sprite, all of one tint.
import os, sys
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '../../onePlantScene/img'))
sys.path.insert(0, HERE)
import draw as one  # noqa: E402
import sheet  # noqa: E402

SIDE, FOOT = one.SIDE, one.FOOT
STAGES = 12
SIZES = [0.42, 0.55, 0.68, 0.8, 0.95]
SHAPES = [(13, 14, 0.52), (20, 13, 0.64), (27, 9, 0.62)]
# Where fruits hang, from the foot: ../flora.js has the same.
HANG = {
    'eggplant': [(-13, -23), (12, -27), (3, -18), (-21, -17), (20, -19), (-5, -33)],
    'bean': [(-12, -26), (11, -29), (1, -21), (-19, -19), (18, -20), (-3, -36)],
    'apple': [(-22, -58), (18, -66), (2, -48), (-6, -76), (30, -52), (-32, -46)],
    'berry': [(-11, -16), (10, -19), (0, -9), (-3, -25), (17, -10), (-18, -8)],
    'lavender': [(-3, -28), (6, -26), (-11, -23), (13, -20), (-18, -17), (19, -14)],
    'mushroom': [(1, -22), (-9, -17), (10, -16), (-16, -11), (17, -10), (4, -11)],
}

BEAN = [
    (0.66, 1.00, 95, 9, 9, 0.0), (0.58, 1.00, 40, 11, 10, 0.1), (0.52, 0.98, 142, 11, 10, 0.1),
    (0.44, 0.86, 8, 13, 11, 0.2), (0.40, 0.82, 172, 13, 11, 0.2), (0.34, 0.76, 62, 11, 10, 0.0), (0.30, 0.70, 124, 11, 10, 0.0),
    (0.22, 0.62, -6, 16, 12, 0.24), (0.18, 0.56, 186, 16, 12, 0.24), (0.70, 0.66, 88, 11, 11, 0.0),
    (0.10, 0.42, 4, 17, 12, 0.24), (0.06, 0.38, 178, 17, 12, 0.24), (0.76, 0.46, 58, 12, 11, 0.1), (0.80, 0.44, 126, 12, 11, 0.1),
    (0.00, 0.24, -10, 13, 10, 0.2), (0.00, 0.20, 192, 13, 10, 0.2),
]


def paste(img, picture, x, y):
    """The picture's upper left corner at (x, y)."""
    h, w = picture.shape[:2]
    H, W = img.shape[:2]
    for yy in range(max(0, -y), min(h, H - y)):
        for xx in range(max(0, -x), min(w, W - x)):
            if picture[yy, xx, 3]:
                img[y + yy, x + xx] = picture[yy, xx]


def small_cap():
    img = np.zeros((6, 7, 4), np.uint8)
    rows = ['...S...', '..LSD..', '.LMMMD.', '.M.D.M.']
    ink = {'S': one.STEM, 'L': one.SHINE, 'M': one.LIGHT, 'D': one.MID}
    mask = np.zeros(img.shape[:2], bool)
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c != '.':
                img[y + 1, x] = (*ink[c], 255)
                mask[y + 1, x] = True
    one.outlined(img, mask)
    return img


CAPS = {False: small_cap(), True: one.cap()}


def caps(img, places, big, foot):
    c = CAPS[big]
    for x, y in places:
        paste(img, c, foot[0] + x - c.shape[1] // 2, foot[1] + y - (3 if big else 2))


def gourd(size):
    """A pumpkin: wide, and ribbed."""
    img = np.zeros((32, 24, 4), np.uint8)
    yy, xx = np.mgrid[0:32, 0:24]
    rx, ry = 11 * size, 8 * size
    x, y = (xx - 11.5) / rx, (yy - 1 - ry) / ry
    mask = x * x + y * y + 0.12 * np.cos(x * 3) * (y < -0.8) < 1
    one.outlined(img, mask, one.GREYS[0])
    one.put(img, mask, one.GREYS[2])
    one.put(img, mask & (y - x * 0.3 < -0.1), one.GREYS[3])
    one.put(img, mask & (y > 0.55), one.GREYS[1])
    one.put(img, mask & (np.abs(np.sin(np.arcsin(np.clip(x / np.sqrt(np.clip(1 - y * y, 0.05, 1)), -1, 1)) * 3)) < 0.22 / size ** 0.5), one.GREYS[1])
    one.put(img, mask & ((x + 0.35) ** 2 * 6 + (y + 0.5) ** 2 * 14 < 1), one.GREYS[4])
    one.put(img, (np.abs(xx - 11.5) < 1) & (yy < 1 + ry * 0.3), one.STEM)
    return img


def cob(size):
    """Of maize, half in its leaves."""
    img = np.zeros((32, 24, 4), np.uint8)
    yy, xx = np.mgrid[0:32, 0:24]
    tall, wide = 17 * size, 3.7 * size
    v = (yy - 1) / tall
    half = wide * np.sqrt(np.clip(1 - np.abs(v * 1.9 - 0.95) ** 2.6, 0, 1))
    mask = (v >= 0) & (v <= 1) & (np.abs(xx - 11.5) < half)
    one.outlined(img, mask, one.GREYS[0])
    one.put(img, mask, one.GREYS[3])
    one.put(img, mask & ((xx + yy) % 2 == 0), one.GREYS[2])
    one.put(img, mask & (xx > 11.5 + half * 0.4), one.GREYS[1])
    husk = mask & (v > 0.5 + np.abs(xx - 11.5) / wide * -0.25 + 0.12)
    one.put(img, husk, one.LIGHT)
    one.put(img, husk & (xx > 12), one.MID)
    return img


def toadstool(size):
    """The cap of a mushroom, with its spots."""
    img = np.zeros((20, 24, 4), np.uint8)
    yy, xx = np.mgrid[0:20, 0:24]
    rx, ry = 7 * size, 7.6 * size
    x, y = (xx - 11.5) / rx, (yy - 1 - ry) / ry
    mask = (x * x + y * y < 1) & (y < 0.12)
    one.outlined(img, mask, one.GREYS[0])
    one.put(img, mask, one.GREYS[3])
    one.put(img, mask & (x > 0.45), one.GREYS[2])
    one.put(img, mask & (y > -0.12), one.GREYS[1])
    if size > 0.6:
        for sx, sy, sr in [(-0.4, -0.45, 0.17), (0.12, -0.72, 0.15), (0.45, -0.3, 0.15), (-0.75, -0.18, 0.1), (0.0, -0.28, 0.1)]:
            one.put(img, mask & ((x - sx) ** 2 + (y - sy) ** 2 < sr * sr * 1.3), one.GREYS[4])
    return img


def fruit(shape, size):
    """Hangs from (12, 1). The first three have the place of their cap empty, and the last three are those with none."""
    if 3 <= shape < 6:
        return [gourd, cob, toadstool][shape - 3](size)
    tall, wide, belly = SHAPES[shape % 6]
    f = one.fruit(tall * size, wide * size, belly)
    if shape >= 6:
        one.put(f, (np.mgrid[0:f.shape[0], 0:f.shape[1]][0] < 2) & (np.abs(np.arange(f.shape[1]) - 11.5) < 1), one.STEM)
        return f
    c = CAPS[size > 0.6]
    x0, y0 = 12 - c.shape[1] // 2, 1 - (3 if size > 0.6 else 2)
    for y in range(c.shape[0]):
        for x in range(c.shape[1]):
            if c[y, x, 3] and 0 <= y + y0 < f.shape[0]:
                f[y + y0, x + x0] = 0
    return f


def grass(g, seeds=False):
    """A tuft: blades from one foot, more and longer as it grows."""
    img = np.zeros((40, 44, 4), np.uint8)
    foot = (22, 37)
    rng = np.random.default_rng(4)
    n = 5 + round(13 * g)
    blades = []
    for k in range(n):
        lean = (k / (n - 1) - 0.5) * 2
        blades.append((lean + rng.uniform(-0.1, 0.1), rng.uniform(0.72, 1.0) * (1 - 0.35 * abs(lean)), k))
    # The far ones first: from the sides to the middle.
    for lean, long, k in sorted(blades, key=lambda b: b[1] + (b[2] % 3) * 0.12):
        tall = (7 + 24 * g) * long
        pts = [(foot[0] + lean * (4 + 13 * g * t ** 1.5) + lean * 2, foot[1] - tall * t * (1 - 0.18 * abs(lean) * t)) for t in np.linspace(0, 1, 9)]
        mask = np.zeros(img.shape[:2], np.uint8)
        cv2.polylines(mask, [np.round(pts).astype(np.int32)], False, 1, 1)
        base = np.zeros_like(mask)
        cv2.polylines(base, [np.round(pts[:6]).astype(np.int32) + [1, 0]], False, 1, 1)
        mask = (mask | base) > 0
        one.outlined(img, mask)
        tone = [one.MID, one.LIGHT, one.SHINE][k % 3]
        one.put(img, mask, tone)
        low = np.zeros_like(mask)
        low[foot[1] - 5:, :] = True
        one.put(img, mask & low, one.DARK)
        if seeds and k % 3 == 1:
            x, y = np.round(pts[-1]).astype(int)
            for dy in range(6):
                for dx in (0, 1):
                    if 0 <= y + dy < 40 and 0 <= x + dx < 44:
                        img[max(0, y + dy - 1), min(43, x + dx)] = (*((222, 196, 116) if (dx + dy) % 2 else (190, 156, 84)), 255)
    return img


def polyline(shape, pts, thick=1):
    mask = np.zeros(shape, np.uint8)
    cv2.polylines(mask, [np.round(pts).astype(np.int32)], False, 1, thick)
    return mask > 0


def shadow(img, foot, wide, tall):
    yy, xx = np.mgrid[0:img.shape[0], 0:img.shape[1]]
    img[((xx - foot[0] - 1) / wide) ** 2 + ((yy - foot[1]) / tall) ** 2 < 1] = (30, 24, 34, 90)


def clover(g):
    """Low, and wider as it grows: leaves of three."""
    img = np.zeros((30, 44, 4), np.uint8)
    foot = (22, 24)
    shadow(img, foot, 4 + 14 * g, 1.6 + 2.4 * g)
    yy, xx = np.mgrid[0:30, 0:44]
    rng = np.random.default_rng(9)
    spots = [(0, -3)] + [(np.cos(a) * r * 16, -3 - np.sin(a) * r * 7 - 3 * (1 - r)) for a, r in [(rng.uniform(0, 2 * np.pi), rng.uniform(0.35, 1)) for _ in range(17)]]
    some = sorted(spots[:3 + round(15 * g)], key=lambda p: p[1])
    for x, y in some:
        x, y = foot[0] + x * (0.35 + 0.65 * g), foot[1] + y * (0.5 + 0.5 * g)
        for a in (np.pi / 2, np.pi / 2 + 2.1, np.pi / 2 - 2.1):
            cx, cy = x + np.cos(a) * 2, y - np.sin(a) * 1.7
            mask = (xx - cx) ** 2 + ((yy - cy) * 1.15) ** 2 < 3.4
            one.outlined(img, mask)
        for a in (np.pi / 2, np.pi / 2 + 2.1, np.pi / 2 - 2.1):
            cx, cy = x + np.cos(a) * 2, y - np.sin(a) * 1.7
            mask = (xx - cx) ** 2 + ((yy - cy) * 1.15) ** 2 < 3.4
            one.put(img, mask, one.LIGHT)
            one.put(img, mask & (yy < cy), one.SHINE)
            one.put(img, mask & (yy > cy + 1), one.MID)
    return img


THISTLE = [
    (0.00, 0.10, -8, 16, 6, 0.10), (0.00, 0.08, 188, 16, 6, 0.10), (0.06, 0.14, 14, 18, 6, 0.16), (0.08, 0.14, 166, 18, 6, 0.16),
    (0.30, 0.36, 32, 14, 5, 0.10), (0.34, 0.40, 148, 14, 5, 0.10), (0.46, 0.56, 24, 12, 5, 0.10), (0.50, 0.60, 158, 12, 5, 0.10),
    (0.62, 0.76, 38, 10, 4, 0.0), (0.66, 0.80, 142, 10, 4, 0.0), (0.12, 0.10, -22, 15, 6, 0.0), (0.14, 0.10, 202, 15, 6, 0.0),
]
FLOWERS = [
    (0.00, 0.10, -4, 12, 6, 0.1), (0.00, 0.10, 184, 12, 6, 0.1), (0.12, 0.24, 30, 12, 5, 0.1), (0.16, 0.26, 150, 12, 5, 0.1),
    (0.34, 0.46, 46, 11, 4, 0.0), (0.38, 0.48, 134, 11, 4, 0.0), (0.56, 0.70, 60, 9, 4, 0.0), (0.60, 0.72, 120, 9, 4, 0.0),
]


def fern(g):
    """Fronds that bend from one foot, each with its leaflets."""
    img = np.zeros((46, 64, 4), np.uint8)
    foot = (32, 41)
    shadow(img, foot, 4 + 17 * g, 1.6 + 2.6 * g)
    n = 3 + round(6 * g)
    order = sorted(range(n), key=lambda k: -abs(k / (n - 1) - 0.5)) if g > 0.2 else range(n)
    for k in list(order)[::-1]:
        lean = (k / (n - 1) - 0.5) * 2
        long = (8 + 23 * g) * (1 - 0.12 * (k % 2))
        pts = [(foot[0] + lean * long * 0.95 * t, foot[1] - long * (1.25 - 0.75 * abs(lean)) * (t - 0.52 * t * t * (0.6 + abs(lean)))) for t in np.linspace(0, 1, 14)]
        mask = polyline(img.shape[:2], pts)
        for m, (x, y) in enumerate(pts[2:]):
            w = (1.4 + 3.8 * g) * np.sin(np.pi * (0.2 + 0.75 * m / 12))
            mask |= polyline(img.shape[:2], [(x - w * 0.5, y - w * 0.75), (x, y), (x + w * 0.5, y + w * 0.75)])
        one.outlined(img, mask)
        tone = [one.LIGHT, one.MID, one.SHINE][k % 3]
        one.put(img, mask, tone)
        one.put(img, polyline(img.shape[:2], pts), one.DARK if tone != one.MID else one.LIGHT)
    return img


def reed(g, seeds=False):
    """Tall and straight, and with brown heads when it seeds."""
    img = np.zeros((70, 44, 4), np.uint8)
    foot = (22, 65)
    rng = np.random.default_rng(6)
    n = 4 + round(9 * g)
    for k in range(n):
        lean = (k / (n - 1) - 0.5) * 2 + rng.uniform(-0.12, 0.12)
        long = (10 + 46 * g) * rng.uniform(0.7, 1) * (1 - 0.22 * abs(lean))
        pts = [(foot[0] + lean * (3 + 6 * g) * (0.5 + t ** 2), foot[1] - long * t) for t in np.linspace(0, 1, 8)]
        mask = polyline(img.shape[:2], pts) | polyline(img.shape[:2], [(x + 1, y) for x, y in pts[:6]])
        one.outlined(img, mask)
        one.put(img, mask, [one.LIGHT, one.MID, one.SHINE][k % 3])
        if seeds and k % 3 == 0:
            x, y = np.round(pts[-1]).astype(int)
            head = np.zeros(img.shape[:2], bool)
            head[max(1, y - 1):y + 9, max(0, x - 1):x + 2] = True
            one.outlined(img, head, (52, 32, 30))
            one.put(img, head, (128, 80, 50))
            head[:, x:] = False
            one.put(img, head, (160, 106, 66))
    return img


NEEDLE, NEEDLE_DARK, NEEDLE_LIGHT = (44, 96, 62), (26, 66, 54), (74, 130, 66)


def pine(g):
    """Skirts of needles, one over the other, narrower to the top."""
    W, H = 84, 124
    img = np.zeros((H, W, 4), np.uint8)
    foot = (42, 117)
    shadow(img, foot, 5 + 24 * g, 1.6 + 4.6 * g)
    yy, xx = np.mgrid[0:H, 0:W]
    tall = 14 + 94 * g ** 0.9
    trunk = (np.abs(xx - foot[0]) < 1 + 3 * g) & (yy <= foot[1]) & (yy > foot[1] - tall * 0.3)
    one.outlined(img, trunk, (40, 28, 34))
    one.put(img, trunk, BARK)
    one.put(img, trunk & (xx > foot[0] + g), BARK_DARK)
    rng = np.random.default_rng(3)
    ragged = rng.random(W)
    fine = rng.random((H, W))
    n = 3 + round(4 * g)
    for k in range(n):
        t = k / n
        low = foot[1] - tall * (0.13 + 0.78 * t)
        high = low - tall * (0.36 - 0.1 * t)
        wide = (4 + 27 * g) * (1 - t) ** 0.85 + 2
        down = (yy - high) / (low - high)
        edge = low + (ragged[np.clip(xx, 0, W - 1)] - 0.5) * (2 + 3 * g) + ((xx - foot[0]) / wide) ** 2 * (1.5 + 3 * g)
        mask = (down > 0) & (yy < edge) & (np.abs(xx - foot[0]) < wide * np.clip(down, 0, 1.2) ** 0.85)
        one.outlined(img, mask, (18, 40, 42))
        one.put(img, mask, NEEDLE)
        light = -(xx - foot[0]) / wide * 0.7 - down * 0.9 + 0.55 + (fine - 0.5) * 0.9
        one.put(img, mask & (light > 0.42), NEEDLE_LIGHT)
        one.put(img, mask & ((light < -0.42) | (yy > edge - 1.5 - 1.5 * g)), NEEDLE_DARK)
        # The tops of the lower branches are in the shade of the next.
    return img


def berry(g, seed=5, tones=None):
    """A bush: balls of leaves down to the ground."""
    dark, mid, light_, shine = tones or (one.DARK, one.MID, one.LIGHT, one.SHINE)
    W, H = 60, 46
    img = np.zeros((H, W, 4), np.uint8)
    foot = (30, 40)
    shadow(img, foot, 4 + 19 * g, 1.6 + 3 * g)
    yy, xx = np.mgrid[0:H, 0:W]
    rng = np.random.default_rng(seed)
    reach = 3.5 + 17 * g ** 0.9
    balls = [(0, 0.2, 0.62)] + [(np.cos(a) * 0.72, 0.1 + np.sin(a) * 0.5, rng.uniform(0.34, 0.46)) for a in np.linspace(0, 2 * np.pi, 9)[:-1]]
    grain = cv2.resize(rng.random((H // 2, W // 2)).astype(np.float32), (W, H), interpolation=cv2.INTER_NEAREST)
    fine = rng.random((H, W))
    for bx, by, r in sorted(balls, key=lambda b: b[1]):
        x0, y0, rr = foot[0] + bx * reach, foot[1] - reach * 0.72 + by * reach * 0.9, max(1.8, r * reach)
        mask = (np.sqrt((xx - x0) ** 2 + ((yy - y0) * 1.1) ** 2) + (grain - 0.5) * 2 * min(1, g + 0.2) < rr) & (yy <= foot[1] + 1)
        one.outlined(img, mask)
        light = -((xx - x0) * 0.35 + (yy - y0)) / rr + (grain - 0.5) * 0.9 + (fine - 0.5) * 0.4
        one.put(img, mask, mid)
        one.put(img, mask & (light > 0.2), light_)
        one.put(img, mask & (light > 0.8), shine)
        one.put(img, mask & (light < -0.35), dark)
    return img


BARK, BARK_DARK, BARK_LIGHT = (122, 84, 58), (78, 52, 44), (156, 112, 74)


def tree(g, seed=2, W=112, H=112, stands=34, stout=5.4, spread=32, wide=0.62, high=0.5, balls_=9, tones=None):
    """A stick with some leaves, and at last a round head on a trunk. An apple tree, but for what is said."""
    dark, mid, light_, shine = tones or (one.DARK, one.MID, one.LIGHT, one.SHINE)
    img = np.zeros((H, W, 4), np.uint8)
    foot = (W // 2, H - 6)
    yy, xx = np.mgrid[0:H, 0:W]
    img[((xx - foot[0] - 2) / (5 + (spread - 2) * g * (0.6 + wide * 0.65))) ** 2 + ((yy - foot[1]) / (1.6 + 5 * g)) ** 2 < 1] = (30, 24, 34, 90)
    trunk = 8 + stands * g ** 0.8
    thick = 1.4 + stout * g
    up = np.clip((foot[1] - yy) / trunk, 0, 1)
    bend = 2.4 * np.sin(up * 3) * g
    half = thick * (1.35 - 0.6 * up) + (up < 0.12) * g * 2
    mask = (yy <= foot[1]) & (yy > foot[1] - trunk) & (np.abs(xx - foot[0] - bend) < half)
    one.outlined(img, mask, (40, 28, 34))
    one.put(img, mask, BARK)
    one.put(img, mask & (xx - foot[0] - bend < -half * 0.35), BARK_LIGHT)
    one.put(img, mask & (xx - foot[0] - bend > half * 0.4), BARK_DARK)
    # The head: balls of leaves, the far ones first, each lit from above.
    rng = np.random.default_rng(seed)
    reach = 6 + spread * g ** 0.85
    cx, cy = foot[0], foot[1] - trunk - reach * 0.55
    balls = [(0, 0, 0.72)]
    for k in range(balls_):
        a = k / balls_ * 2 * np.pi + rng.uniform(-0.2, 0.2)
        balls.append((np.cos(a) * wide, np.sin(a) * high, rng.uniform(0.36, 0.5)))
    grain = rng.random((H, W))
    grain = cv2.resize(grain[:H // 3 + 1, :W // 3 + 1].astype(np.float32), (W, H), interpolation=cv2.INTER_NEAREST)
    fine = rng.random((H, W))
    for bx, by, r in sorted(balls, key=lambda b: b[1]):
        x0, y0, rr = cx + bx * reach, cy + by * reach, max(2.6, r * reach)
        d = np.sqrt((xx - x0) ** 2 + ((yy - y0) * 1.12) ** 2) + (grain - 0.5) * 3.2 * min(1, g + 0.3)
        mask = d < rr
        one.outlined(img, mask)
        light = -((xx - x0) * 0.35 + (yy - y0)) / rr + (grain - 0.5) * 0.9 + (fine - 0.5) * 0.35
        one.put(img, mask, mid)
        one.put(img, mask & (light > 0.1), light_)
        one.put(img, mask & (light > 0.68), shine)
        one.put(img, mask & (light < -0.42), dark)
    return img


def bare(g, seed, W, H, stands, stout, spread, foot_up=6, trunks=1):
    """The same tree with no leaves: they are on the ground. With more than one trunk, a bush."""
    img = np.zeros((H, W, 4), np.uint8)
    foot = (W // 2, H - foot_up)
    yy, xx = np.mgrid[0:H, 0:W]
    rng = np.random.default_rng(seed)
    reach = 6 + spread * g ** 0.85
    around = np.sqrt(((xx - foot[0] - 2) / (reach * 0.95)) ** 2 + ((yy - foot[1]) / (2 + reach * 0.17)) ** 2)
    img[around < 0.75] = (30, 24, 34, 60)
    for r in FALLEN:
        img[(around < 1) & (rng.random((H, W)) > 0.93 + 0.05 * around)] = (*r, 255)
    trunk = 8 + stands * g ** 0.8
    wood = np.zeros((H, W), np.uint8)

    def limb(x, y, a, long, thick, left):
        tx, ty = x + np.cos(a) * long, y - np.sin(a) * long
        cv2.line(wood, (round(x), round(y)), (round(tx), round(ty)), 255, max(1, round(thick)))
        if left == 0 or long < 2.5:
            return
        many = 3 if left > 2 else 2
        for k in range(many):
            turn = (k - (many - 1) / 2) * rng.uniform(0.6, 0.95) + rng.uniform(-0.16, 0.16)
            # Up again, little by little.
            b = a + turn
            limb(tx, ty, b + (np.pi / 2 - b) * 0.12, long * rng.uniform(0.62, 0.8), thick * 0.58, left - 1)

    if trunks == 1:
        limb(foot[0], foot[1] - 1, np.pi / 2 + 0.05, trunk * 1.05, (1.4 + stout * g) * 1.5, 0)
        for k, a in enumerate(np.linspace(0.5, np.pi - 0.5, 5)):
            limb(foot[0], foot[1] - trunk * (0.86 + 0.14 * (k % 2)), a, reach * 0.52, (1.4 + stout * g) * 0.75, 3)
    else:
        for a in np.linspace(0.45, np.pi - 0.45, trunks):
            limb(foot[0] + np.cos(a) * reach * 0.2, foot[1], a, reach * 0.55, 1 + 1.2 * g, 2)
    mask = wood > 0
    if trunks == 1:
        one.outlined(img, mask, (40, 28, 34))
    one.put(img, mask, BARK)
    one.put(img, mask & ~np.roll(mask, 1, 1), BARK_LIGHT)
    one.put(img, mask & ~np.roll(mask, -1, 1) & np.roll(mask, 1, 1), BARK_DARK)
    return img


FALLEN = ((186, 118, 44), (206, 152, 60), (150, 84, 44))
# Light and yellow: each tree has its own colour over it.
FALL = ((184, 128, 52), (220, 164, 66), (240, 194, 92), (252, 222, 134))
OAK = ((38, 74, 46), (66, 104, 48), (100, 136, 48), (134, 164, 58))
ORANGE = ((24, 72, 48), (36, 104, 52), (62, 138, 52), (110, 172, 62))
JUNIPER = ((28, 56, 60), (44, 84, 74), (70, 116, 88), (112, 154, 112))
HEATHER = ((52, 72, 60), (78, 102, 66), (108, 130, 74), (140, 158, 88))


def oak(g, tones=OAK):
    return tree(g, 8, 150, 128, 32, 9, 42, 0.78, 0.46, 12, tones)


def orange(g):
    return tree(g, 4, 100, 98, 24, 4.6, 29, 0.56, 0.52, 9, ORANGE)


def palm(g):
    """A bent trunk with rings, and fronds that fall from its top."""
    W, H = 110, 124
    img = np.zeros((H, W, 4), np.uint8)
    foot = (50, 117)
    shadow(img, foot, 4 + 20 * g, 1.6 + 4 * g)
    yy, xx = np.mgrid[0:H, 0:W]
    tall = 5 + 72 * g ** 0.9
    up = np.clip((foot[1] - yy) / tall, 0, 1)
    lean = 11 * g * up ** 1.7
    half = 1.2 + 2.6 * g * (1.25 - 0.5 * up) + (up < 0.06) * g * 2
    mask = (yy <= foot[1]) & (yy > foot[1] - tall) & (np.abs(xx - foot[0] - lean) < half)
    one.outlined(img, mask, (40, 28, 34))
    one.put(img, mask, (150, 116, 80))
    one.put(img, mask & (xx - foot[0] - lean < -half * 0.3), (180, 144, 100))
    one.put(img, mask & ((foot[1] - yy) % 6 == 0), (104, 76, 58))
    top = (foot[0] + 11 * g, foot[1] - tall)
    n = 5 + round(6 * g)
    angles = np.linspace(-28, 208, n)
    for k in sorted(range(n), key=lambda k: -abs(np.sin(np.radians(angles[k])))):
        a = np.radians(angles[k])
        long = (9 + 29 * g) * (0.86 + 0.14 * (k % 2))
        pts = [(top[0] + np.cos(a) * long * t, top[1] - np.sin(a) * long * 0.62 * t + long * 0.62 * t * t) for t in np.linspace(0, 1, 16)]
        leaflets = polyline(img.shape[:2], pts)
        for m, (x, y) in enumerate(pts[2:]):
            w = (2 + 6.5 * g) * np.sin(np.pi * (0.24 + 0.7 * m / 14))
            leaflets |= polyline(img.shape[:2], [(x, y), (x + np.cos(a) * 1.5, y + w)]) | polyline(img.shape[:2], [(x, y), (x + np.cos(a) * 2, y - w * 0.3)])
        one.outlined(img, leaflets)
        one.put(img, leaflets, [one.MID, one.LIGHT][k % 2])
        one.put(img, leaflets & (np.roll(leaflets, 1, 0) == 0), one.SHINE if k % 2 else one.LIGHT)
        one.put(img, polyline(img.shape[:2], pts), one.STEM)
    return img


def cactus(g):
    """A column, and arms when it is old."""
    W, H = 56, 72
    img = np.zeros((H, W, 4), np.uint8)
    foot = (28, 66)
    shadow(img, foot, 4 + 12 * g, 1.6 + 2.4 * g)
    yy, xx = np.mgrid[0:H, 0:W]

    def limb(pts, r):
        d = np.full((H, W), 1e9)
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            t = np.clip(((xx - ax) * (bx - ax) + (yy - ay) * (by - ay)) / max(1e-6, (bx - ax) ** 2 + (by - ay) ** 2), 0, 1)
            d = np.minimum(d, np.hypot(xx - ax - t * (bx - ax), yy - ay - t * (by - ay)))
        mask = (d < r) & (yy <= foot[1])
        one.outlined(img, mask, (20, 52, 46))
        one.put(img, mask, (70, 142, 84))
        x = xx - pts[-1][0]
        one.put(img, mask & (x < -r * 0.25), (106, 176, 96))
        one.put(img, mask & (x > r * 0.45), (44, 104, 74))
        one.put(img, mask & (np.abs(xx - pts[-1][0]) < 0.6), (52, 116, 76))
        one.put(img, mask & ((xx * 2 + yy * 3) % 11 == 0), (226, 226, 190))

    tall, r = 6 + 44 * g ** 0.9, 2.2 + 4.6 * g
    if g > 0.45:
        s = min(1, (g - 0.45) / 0.45)
        limb([(foot[0], foot[1] - tall * 0.42), (foot[0] - 14, foot[1] - tall * 0.42), (foot[0] - 14, foot[1] - tall * (0.42 + 0.3 * s))], r * 0.62)
    if g > 0.62:
        s = min(1, (g - 0.62) / 0.38)
        limb([(foot[0], foot[1] - tall * 0.3), (foot[0] + 14, foot[1] - tall * 0.3), (foot[0] + 14, foot[1] - tall * (0.3 + 0.3 * s))], r * 0.58)
    limb([(foot[0], foot[1]), (foot[0], foot[1] - tall + r)], r)
    return img


SUNFLOWER = [
    (0.00, 0.08, -6, 13, 9, 0.2), (0.00, 0.08, 186, 13, 9, 0.2), (0.14, 0.24, 12, 17, 12, 0.24), (0.20, 0.32, 170, 17, 12, 0.24),
    (0.34, 0.46, 24, 15, 11, 0.24), (0.40, 0.54, 158, 15, 11, 0.24), (0.56, 0.68, 34, 12, 9, 0.2), (0.62, 0.76, 148, 12, 9, 0.2),
]
MAIZE = [
    (0.00, 0.06, 16, 17, 5, 0.3), (0.00, 0.06, 164, 17, 5, 0.3), (0.10, 0.20, 40, 24, 6, 0.55), (0.18, 0.28, 142, 24, 6, 0.55),
    (0.30, 0.42, 34, 25, 6, 0.55), (0.36, 0.50, 148, 25, 6, 0.55), (0.50, 0.64, 46, 21, 5, 0.5), (0.56, 0.72, 136, 21, 5, 0.5),
    (0.72, 0.92, 64, 13, 4, 0.2), (0.76, 0.94, 118, 13, 4, 0.2),
]
PUMPKIN = [
    (0.52, 0.7, 62, 13, 14, 0.1), (0.46, 0.7, 120, 13, 14, 0.1), (0.30, 0.55, 26, 18, 16, 0.2), (0.24, 0.5, 156, 18, 16, 0.2),
    (0.62, 0.9, 88, 11, 12, 0.0), (0.12, 0.25, 4, 22, 15, 0.12), (0.06, 0.2, 177, 22, 15, 0.12),
    (0.00, 0.12, -20, 15, 12, 0.05), (0.00, 0.10, 200, 15, 12, 0.05),
]
STRAWBERRY = [
    (0.40, 0.9, 76, 9, 9, 0.0), (0.34, 0.9, 118, 9, 9, 0.0), (0.24, 0.7, 40, 11, 9, 0.1), (0.18, 0.7, 144, 11, 9, 0.1),
    (0.08, 0.4, 12, 13, 9, 0.1), (0.04, 0.4, 170, 13, 9, 0.1), (0.00, 0.2, -14, 10, 8, 0.0), (0.00, 0.2, 194, 10, 8, 0.0),
]


def lavender(g):
    """Thin stems from one foot. The spikes are its flowers."""
    img = np.zeros((44, 52, 4), np.uint8)
    foot = (26, 38)
    shadow(img, foot, 4 + 13 * g, 1.6 + 2.2 * g)
    tops = [HANG['lavender'][k] for k in range(6)] + [(-6, -14), (6, -15), (-15, -10), (15, -10), (0, -17)]
    for k in sorted(range(len(tops)), key=lambda k: tops[k][1]):
        if k / len(tops) > 0.25 + g:
            continue
        x, y = tops[k][0] * (0.3 + 0.7 * g), tops[k][1] * (0.22 + 0.78 * g) - 2
        mask = polyline(img.shape[:2], [(foot[0] + x * 0.25, foot[1]), (foot[0] + x * 0.6, foot[1] + y * 0.5), (foot[0] + x, foot[1] + y)])
        low = polyline(img.shape[:2], [(foot[0] + x * 0.3 + 1, foot[1] - 1), (foot[0] + x * 0.62 + 1, foot[1] + y * 0.5)])
        one.outlined(img, mask | low)
        one.put(img, mask, (138, 164, 112))
        one.put(img, low, (92, 128, 92))
    return img


def spike():
    img = np.zeros((14, 9, 4), np.uint8)
    yy, xx = np.mgrid[0:14, 0:9]
    mask = (np.abs(xx - 4) < 1.1 + 1.3 * np.sin(np.clip((yy - 1) / 11, 0, 1) * np.pi) * (0.7 + 0.5 * (yy % 3 != 0))) & (yy > 0) & (yy < 12)
    one.outlined(img, mask, one.GREYS[0])
    one.put(img, mask, one.GREYS[3])
    one.put(img, mask & ((yy + xx) % 3 == 0), one.GREYS[4])
    one.put(img, mask & (xx > 4) & (yy % 3 == 1), one.GREYS[2])
    return img


def sun():
    """A sunflower's head: petals round a dark middle."""
    n = 21
    img = np.zeros((n, n, 4), np.uint8)
    yy, xx = np.mgrid[0:n, 0:n] - (n - 1) / 2
    rr, a = np.hypot(xx, yy), np.arctan2(yy, xx)
    mask = rr < 7 + 1.9 * np.cos(12 * a)
    one.outlined(img, mask, one.GREYS[0])
    one.put(img, mask, one.GREYS[4])
    one.put(img, mask & (np.cos(12 * a) < 0), one.GREYS[2])
    one.put(img, rr < 4.3, (58, 38, 34))
    one.put(img, (rr < 3.2) & ((xx + yy) % 2 == 0), (112, 74, 46))
    return img


def lily(g):
    """Round leaves that lie on the water, each with its notch: more of them, and wider, as it grows."""
    img = np.zeros((40, 72, 4), np.uint8)
    foot = (36, 24)
    yy, xx = np.mgrid[0:40, 0:72]
    pads = [(0, 0, 1), (-15, -5, 0.85), (15, -4, 0.9), (-3, -11, 0.8), (-21, 4, 0.7), (20, 5, 0.75), (4, 7, 0.8), (12, -13, 0.62)]
    for k, (x, y, r) in enumerate(sorted(pads[:1 + round(7 * g)], key=lambda q: q[1])):
        wide = (3.4 + 6.4 * g) * r
        dx, dy = xx - foot[0] - x * (0.35 + 0.65 * g), (yy - foot[1] - y * (0.35 + 0.65 * g)) / 0.52
        turn = np.angle(dx + 1j * dy) - (0.6 + k * 1.9)
        mask = (np.hypot(dx, dy) < wide) & ~((np.abs((turn + np.pi) % (2 * np.pi) - np.pi) < 0.32) & (np.hypot(dx, dy) > 1.2))
        img[np.hypot(dx - 1, dy - 2.6) < wide + 1] = (22, 52, 74, 110)
        one.outlined(img, mask)
        one.put(img, mask, one.MID)
        one.put(img, mask & (dy < -0.1 * wide), one.LIGHT)
        one.put(img, mask & (np.hypot(dx + wide * 0.2, dy + wide * 0.35) < wide * 0.3), one.SHINE)
        one.put(img, mask & (dy > wide * 0.62), one.DARK)
    return img


def pondweed(g):
    """Long soft leaves under the water, all one way."""
    img = np.zeros((40, 60, 4), np.uint8)
    foot = (30, 32)
    yy, xx = np.mgrid[0:40, 0:60]
    rng = np.random.default_rng(4)
    for k in range(3 + round(10 * g)):
        x0, y0 = foot[0] + rng.uniform(-15, 15) * (0.3 + 0.7 * g), foot[1] - rng.uniform(0, 9) * g
        long, sway = (5 + 17 * g) * rng.uniform(0.7, 1.1), rng.uniform(0.6, 1.2)
        t = np.linspace(0, 1, 26)
        px, py = x0 + np.sin(t * 5 + k) * 2.4 * sway * t + t * long * 0.42, y0 - t * long * 0.8
        mask = np.zeros(img.shape[:2], bool)
        for a, b, w in zip(px, py, t):
            mask |= (np.abs(xx - a) <= 1.5 * (1 - w * 0.7)) & (np.abs(yy - b) <= 0.8)
        one.put(img, mask, (30, 88, 78) if k % 3 == 0 else (44, 112, 84) if k % 3 == 1 else (66, 134, 88))
    img[..., 3] = (img[..., 3] * 0.8).astype(np.uint8)
    return img


def lotus():
    """Its flower, open on the water, in greys."""
    img = np.zeros((15, 19, 4), np.uint8)
    yy, xx = np.mgrid[0:15, 0:19]
    for x, y, a, tone in [(-5.4, 0.6, -62, 176), (5.4, 0.6, 62, 176), (-3.4, -1.2, -34, 208), (3.4, -1.2, 34, 208), (0, -2, 0, 236), (-2.4, 1.2, -22, 246), (2.4, 1.2, 22, 246)]:
        r = np.radians(a)
        dx, dy = xx - 9 - x, yy - 8 - y
        u, v = dx * np.cos(r) + dy * np.sin(r), -dx * np.sin(r) + dy * np.cos(r)
        mask = (u / 2) ** 2 + (v / 4.3) ** 2 < 1
        one.outlined(img, mask, (74, 60, 78))
        one.put(img, mask, (tone,) * 3)
    one.put(img, (np.abs(xx - 9) < 1.6) & (np.abs(yy - 9.4) < 1.2), (250, 206, 92))
    return img


def cushion(g):
    """Fat little leaves in roses, close together on the stone."""
    img = np.zeros((32, 52, 4), np.uint8)
    foot = (26, 25)
    shadow(img, foot, 4 + 17 * g, 1.6 + 3.4 * g)
    yy, xx = np.mgrid[0:32, 0:52]
    rng = np.random.default_rng(9)
    places = [(0, -4)] + [(np.cos(a) * 11.5, -4.2 + np.sin(a) * 5) for a in np.linspace(0.3, 2 * np.pi + 0.3, 8)[:-1]] + [(-5, -7.6), (6, -7.2), (-17, -2.4), (17.6, -3)]
    for x, y in sorted(places[:2 + round(10 * g)], key=lambda q: q[1]):
        r = (1.8 + 3.4 * g) * rng.uniform(0.85, 1.1)
        dx, dy = xx - foot[0] - x * (0.3 + 0.7 * g), (yy - foot[1] - y * (0.4 + 0.6 * g)) * 1.18
        d, a = np.hypot(dx, dy), np.angle(dx + 1j * dy)
        mask = d < r * (0.86 + 0.2 * np.cos(a * 6 + x))
        one.outlined(img, mask, (44, 50, 58))
        one.put(img, mask, (92, 132, 104))
        one.put(img, mask & (np.cos(a * 6 + x) > 0.2) & (d > r * 0.3), (128, 166, 124))
        one.put(img, mask & (d > r * 0.72) & (dy > 0), (150, 96, 92))
        one.put(img, mask & (d < r * 0.34), (176, 204, 150))
    return img


def mushroom(g, n=0):
    """Buttons that come up; grown, `n` stems, and their caps are its fruits."""
    img = np.zeros((34, 48, 4), np.uint8)
    foot = (24, 28)
    shadow(img, foot, 4 + 11 * g, 1.6 + 2 * g)
    yy, xx = np.mgrid[0:34, 0:48]
    places = HANG['mushroom'][:n] if n else HANG['mushroom'][:2 + round(4 * g)]
    for x, y in sorted(places, key=lambda p: p[1] + abs(p[0]) * 0.4):
        # Each on its own foot: a tall one stands nearer the middle.
        root = foot[1] - 2 + (3 - abs(x) * 0.2) * (1 if x % 2 else -0.4)
        high = foot[1] + y + 5 if n else root - 2.5 - 4.5 * g * (0.6 + 0.4 * (x % 3 == 0))
        half = 1.7 if n else 1 + 1.2 * g
        mask = (np.abs(xx - foot[0] - x) < half) & (yy <= root) & (yy >= high)
        if not n:
            mask |= ((xx - foot[0] - x) / (1.6 + 1.7 * g)) ** 2 + ((yy - high) / (1.4 + 1.5 * g)) ** 2 < 1
        one.outlined(img, mask, (70, 56, 60))
        one.put(img, mask, (236, 224, 204))
        one.put(img, mask & (xx > foot[0] + x + 0.4), (200, 184, 168))
    return img


frames = {}
for name, leaves, high, wide in [('eggplant', one.LEAVES, 33, 19), ('bean', BEAN, 35, 14)]:
    for k in range(STAGES):
        frames[f'{name}{k}'] = (one.plant(k / (STAGES - 1), leaves, high, wide), (32, FOOT))
    for n in range(1, 7):
        for big in (False, True):
            img = one.plant(1, leaves, high, wide)
            caps(img, HANG[name][:n], big, (32, FOOT))
            frames[f'{name}With{n}{"b" if big else "s"}'] = (img, (32, FOOT))
for k in range(STAGES):
    frames[f'grass{k}'] = (grass(k / (STAGES - 1)), (22, 37))
frames['grassSeeds'] = (grass(1, True), (22, 37))
for k in range(STAGES):
    g = k / (STAGES - 1)
    frames[f'apple{k}'] = (tree(g), (56, 106))
    frames[f'oak{k}'] = (oak(g), (75, 122))
    frames[f'orange{k}'] = (orange(g), (50, 92))
    frames[f'palm{k}'] = (palm(g), (50, 117))
    frames[f'cactus{k}'] = (cactus(g), (28, 66))
    frames[f'sunflower{k}'] = (one.plant(g, SUNFLOWER, 46, 11), (32, FOOT))
    frames[f'maize{k}'] = (one.plant(g, MAIZE, 44, 13), (32, FOOT))
    frames[f'pumpkin{k}'] = (one.plant(g, PUMPKIN, 8, 21), (32, FOOT))
    frames[f'strawberry{k}'] = (one.plant(g, STRAWBERRY, 6, 12), (32, FOOT))
    frames[f'lavender{k}'] = (lavender(g), (26, 38))
    frames[f'heather{k}'] = (berry(g, 11, HEATHER)[:, :], (30, 40))
    frames[f'juniper{k}'] = (berry(g, 23, JUNIPER), (30, 40))
    frames[f'lily{k}'] = (lily(g), (36, 24))
    frames[f'pondweed{k}'] = (pondweed(g), (30, 32))
    frames[f'stonecrop{k}'] = (cushion(g), (26, 25))
    frames[f'mushroom{k}'] = (mushroom(g), (24, 28))
for k in range(STAGES // 2):
    g = (2 * k + 1) / (STAGES - 1)
    frames[f'appleFall{k}'] = (tree(g, tones=FALL), (56, 106))
    frames[f'oakFall{k}'] = (oak(g, FALL), (75, 122))
    frames[f'berryFall{k}'] = (berry(g, tones=FALL), (30, 40))
    frames[f'appleBare{k}'] = (bare(g, 3, 112, 112, 34, 5.4, 32), (56, 106))
    frames[f'oakBare{k}'] = (bare(g, 12, 150, 128, 32, 9, 42), (75, 122))
    frames[f'berryBare{k}'] = (bare(g, 5, 60, 46, 0, 0, 17, 6, 7), (30, 40))
for n in range(1, 7):
    frames[f'mushroomWith{n}'] = (mushroom(1, n), (24, 28))
for k in range(STAGES):
    g = k / (STAGES - 1)
    frames[f'clover{k}'] = (clover(g), (22, 24))
    frames[f'thistle{k}'] = (one.plant(g, THISTLE, 36, 13), (32, FOOT))
    frames[f'wildflower{k}'] = (one.plant(g, FLOWERS, 25, 9), (32, FOOT))
    frames[f'fern{k}'] = (fern(g), (32, 41))
    frames[f'reed{k}'] = (reed(g), (22, 65))
    frames[f'pine{k}'] = (pine(g), (42, 117))
    frames[f'berry{k}'] = (berry(g), (30, 40))
frames['fernSeeds'] = (fern(1), (32, 41))
frames['reedSeeds'] = (reed(1, True), (22, 65))
frames['pineSeeds'] = (pine(1), (42, 117))
for shape in range(9):
    for s, size in enumerate(SIZES):
        f = fruit(shape, size)
        frames[f'fruit{shape}{s}'] = (f, (12, 1), 0.1)
f = one.flower()[1:12, 1:12]
frames['flower'] = (f, (5, 3), 0.1)
frames['lotus'] = (lotus(), (9, 3), 0.1)
frames['spike'] = (spike(), (4, 3), 0.1)
frames['sun'] = (sun(), (10, 3), 0.1)
print(sheet.save(frames, os.path.join(HERE, '../img'), 'flora', 1024))
