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


def fruit(shape, size):
    """Hangs from (12, 1), with the cap's place empty."""
    tall, wide, belly = SHAPES[shape]
    f = one.fruit(tall * size, wide * size, belly)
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


def berry(g, seed=5):
    """A bush: balls of leaves down to the ground."""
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
        one.put(img, mask, one.MID)
        one.put(img, mask & (light > 0.2), one.LIGHT)
        one.put(img, mask & (light > 0.8), one.SHINE)
        one.put(img, mask & (light < -0.35), one.DARK)
    return img


BARK, BARK_DARK, BARK_LIGHT = (122, 84, 58), (78, 52, 44), (156, 112, 74)


def apple(g, seed=2):
    """A tree: a stick with some leaves, and at last a round head on a trunk."""
    W, H = 112, 112
    img = np.zeros((H, W, 4), np.uint8)
    foot = (56, 106)
    yy, xx = np.mgrid[0:H, 0:W]
    img[((xx - 58) / (5 + 30 * g)) ** 2 + ((yy - foot[1]) / (1.6 + 5 * g)) ** 2 < 1] = (30, 24, 34, 90)
    trunk = 8 + 34 * g ** 0.8
    thick = 1.4 + 5.4 * g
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
    reach = 6 + 32 * g ** 0.85
    cx, cy = foot[0], foot[1] - trunk - reach * 0.55
    balls = [(0, 0, 0.72)]
    for k in range(9):
        a = k / 9 * 2 * np.pi + rng.uniform(-0.2, 0.2)
        balls.append((np.cos(a) * 0.62, np.sin(a) * 0.5, rng.uniform(0.36, 0.5)))
    grain = rng.random((H, W))
    grain = cv2.resize(grain[:H // 3 + 1, :W // 3 + 1].astype(np.float32), (W, H), interpolation=cv2.INTER_NEAREST)
    fine = rng.random((H, W))
    for bx, by, r in sorted(balls, key=lambda b: b[1]):
        x0, y0, rr = cx + bx * reach, cy + by * reach, max(2.6, r * reach)
        d = np.sqrt((xx - x0) ** 2 + ((yy - y0) * 1.12) ** 2) + (grain - 0.5) * 3.2 * min(1, g + 0.3)
        mask = d < rr
        one.outlined(img, mask)
        light = -((xx - x0) * 0.35 + (yy - y0)) / rr + (grain - 0.5) * 0.9 + (fine - 0.5) * 0.35
        one.put(img, mask, one.MID)
        one.put(img, mask & (light > 0.1), one.LIGHT)
        one.put(img, mask & (light > 0.68), one.SHINE)
        one.put(img, mask & (light < -0.42), one.DARK)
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
    frames[f'apple{k}'] = (apple(k / (STAGES - 1)), (56, 106))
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
for shape in range(3):
    for s, size in enumerate(SIZES):
        f = fruit(shape, size)
        frames[f'fruit{shape}{s}'] = (f, (12, 1), 0.1)
f = one.flower()[1:12, 1:12]
frames['flower'] = (f, (5, 3), 0.1)
print(sheet.save(frames, os.path.join(HERE, '../img'), 'flora', 1024))
