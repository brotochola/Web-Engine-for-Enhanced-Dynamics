# Draws this demo's pictures (python3 draw.py, with numpy and opencv): a plant at twelve moments of its growth with no fruit
# on it, and its flower and fruit in greys, for the tint of its genes to colour. The greens and the dark outline are those of
# the LPC bushes in demos/img/objetos, and the ground has some of them on it.
import json, os
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OBJECTS = os.path.join(HERE, '../../img/objetos/lpc_revised_recortado')
LINE, DARK, MID, LIGHT, SHINE = (25, 51, 45), (37, 86, 46), (62, 120, 49), (92, 154, 42), (124, 184, 47)
STEM, STEM_DARK = (104, 142, 70), (52, 92, 52)
SIDE, FOOT = 64, 60


def put(img, mask, colour):
    img[mask] = (*colour, 255)


def outlined(img, mask, line=LINE):
    grown = cv2.dilate(mask.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))) > 0
    put(img, grown & ~mask, line)


def leaf(img, x, y, angle, length, width, droop):
    """A broad leaf from (x, y), `angle` in degrees, 0 to the right and 90 up."""
    yy, xx = np.mgrid[0:SIDE, 0:SIDE]
    a = np.radians(angle)
    dx, dy = xx - x, yy - y
    u = (dx * np.cos(a) - dy * np.sin(a)) / length
    v = dx * np.sin(a) + dy * np.cos(a)
    v = v * (1 if np.cos(a) >= 0 else -1) - droop * np.clip(u, 0, 1) ** 2 * length
    inside = (u > 0) & (u < 1)
    half = np.zeros(u.shape)
    half[inside] = width / 2 * np.sin(np.pi * u[inside] ** 0.72) ** 0.8 * (1 + 0.1 * np.sin(u[inside] * 17))
    mask = inside & (np.abs(v) < half) & (half > 0.6)
    outlined(img, mask)
    t = np.divide(v, half, out=np.zeros(u.shape), where=half > 0)
    put(img, mask, MID)
    put(img, mask & (t < 0.05), LIGHT)
    put(img, mask & (t < -0.45) & (u > 0.25) & (u < 0.85), SHINE)
    put(img, mask & (t > 0.62), DARK)
    if length > 9:
        put(img, mask & (((u * 5 - np.abs(t) * 0.9) % 1) < 0.2) & (np.abs(t) > 0.15) & (np.abs(t) < 0.8), DARK)
    put(img, mask & (np.abs(v) < 0.5) & (u < 0.88), STEM)


def stem(img, points, thick):
    mask = np.zeros((SIDE, SIDE), np.uint8)
    cv2.polylines(mask, [np.round(points).astype(np.int32)], False, 1, thick)
    mask = mask > 0
    outlined(img, mask)
    put(img, mask, STEM)
    put(img, mask & ~np.roll(mask, -1, 1), STEM_DARK)


# When each leaf comes, how high up the stem, to where it looks, its length, width and droop. The far ones first.
LEAVES = [
    (0.62, 1.00, 112, 15, 11, 0.0), (0.50, 0.95, 40, 20, 13, 0.10), (0.44, 0.84, 146, 18, 13, 0.12),
    (0.36, 0.78, 14, 21, 14, 0.24), (0.28, 0.64, 168, 23, 16, 0.24),
    (0.18, 0.52, -4, 24, 16, 0.26), (0.10, 0.38, 184, 22, 15, 0.24), (0.76, 0.60, 66, 14, 12, 0.1),
    (0.00, 0.26, -12, 16, 11, 0.2), (0.00, 0.20, 196, 15, 10, 0.2),
]


def plant(g, leaves=LEAVES, high=33, wide=19):
    """One at `g` of its growth, 0 to 1. Others are drawn with it too, with their own leaves."""
    img = np.zeros((SIDE, SIDE, 4), np.uint8)
    yy, xx = np.mgrid[0:SIDE, 0:SIDE]
    img[((xx - 33) / (4 + wide * g)) ** 2 + ((yy - FOOT) / (1.5 + 2.6 * g)) ** 2 < 1] = (30, 24, 34, 90)
    tall = 5 + high * g ** 0.8
    at = lambda h: (32 + 1.6 * np.sin(h * 4) * g, FOOT - tall * h)
    stem(img, np.array([at(h) for h in np.linspace(0, 0.95, 8)]), 1 if g < 0.35 else 2)
    for born, high, angle, length, width, droop in leaves:
        grown = min(1, (g - born) / 0.42 + (0.32 if born == 0 else 0.12))
        if g < born or grown <= 0:
            continue
        x, y = at(high)
        # A young plant's leaves look up, and its first ones are small.
        up = (1 - g) * 26 * (1 if np.cos(np.radians(angle)) >= 0 else -1)
        leaf(img, x, y, angle + up, max(3.5, length * grown), max(2.6, width * grown), droop * g)
    return img


GREYS = [(74, 74, 82), (150, 150, 158), (198, 198, 204), (232, 232, 236), (255, 255, 255)]


def fruit(tall, wide, belly):
    """Hangs from the middle of its upper edge. `belly`: how far down it is at its widest."""
    w, h = 24, 32
    img = np.zeros((h, w, 4), np.uint8)
    yy, xx = np.mgrid[0:h, 0:w]
    v = (yy - 1) / tall
    x = (xx - (w - 1) / 2)
    inside = (v >= 0) & (v <= 1)
    half = np.zeros(v.shape)
    p = np.log(0.5) / np.log(belly)
    half[inside] = wide / 2 * np.sin(np.pi * (0.1 + 0.9 * v[inside]) ** p) ** 0.62
    mask = inside & (np.abs(x) < half)
    outlined(img, mask, GREYS[0])
    t = np.divide(x, half, out=np.zeros(v.shape), where=half > 0)
    put(img, mask, GREYS[2])
    put(img, mask & (t < 0.2), GREYS[3])
    put(img, mask & ((t > 0.62) | (v > 0.9)), GREYS[1])
    put(img, mask & (np.abs(t + 0.42) < 0.17) & (v > 0.3) & (v < 0.68), GREYS[4])
    return img


def cap():
    rows = ['....S....', '....S....', '...LSD...', '.LMMSMMD.', 'LMMMMMMMD', 'LM.LMD.MD', 'L..LMD..D', '....D....']
    ink = {'S': STEM, 'L': SHINE, 'M': LIGHT, 'D': MID}
    img = np.zeros((len(rows) + 2, 11, 4), np.uint8)
    mask = np.zeros(img.shape[:2], bool)
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c != '.':
                img[y + 1, x + 1] = (*ink[c], 255)
                mask[y + 1, x + 1] = True
    outlined(img, mask)
    return img


def flower():
    n = 13
    img = np.zeros((n, n, 4), np.uint8)
    yy, xx = np.mgrid[0:n, 0:n] - (n - 1) / 2
    r, a = np.sqrt(xx * xx + yy * yy), np.arctan2(yy, xx) + np.pi / 2
    mask = r < 3.1 + 2.1 * np.cos(5 * a)
    outlined(img, mask, GREYS[0])
    put(img, mask, GREYS[3])
    put(img, mask & (r > 3.2), GREYS[4])
    put(img, mask & (np.cos(5 * a) < -0.2), GREYS[2])
    put(img, r < 1.5, (255, 214, 70))
    return img


def ground(w=720, h=480):
    rng = np.random.default_rng(5)
    def noise(cell):
        small = rng.random((h // cell + 3, w // cell + 3)).astype(np.float32)
        return cv2.resize(small, (w, h), interpolation=cv2.INTER_CUBIC)
    img = np.zeros((h, w, 3), np.uint8)
    img[:] = (98, 148, 66)
    n = noise(48) * 0.6 + noise(17) * 0.4
    img[n > 0.58] = (106, 157, 68)
    img[n < 0.4] = (89, 139, 65)
    for _ in range(2600):
        x, y = rng.integers(2, w - 3), rng.integers(4, h - 2)
        c = (76, 124, 60) if rng.random() < 0.6 else (124, 172, 78)
        img[y - rng.integers(1, 3):y + 1, x] = c
        img[y, x + 1] = c
    # The bed: earth that was turned.
    yy, xx = np.mgrid[0:h, 0:w]
    edge = ((xx - w / 2) / 58) ** 2 + ((yy - h / 2 - 4) / 24) ** 2 + (noise(9) - 0.5) * 0.28
    img[edge < 1.1] = (70, 106, 52)
    img[edge < 1] = (112, 76, 52)
    img[(edge < 0.93) & (noise(6) > 0.52)] = (128, 88, 60)
    img[(edge < 0.95) & (((yy + (noise(12) * 5).astype(int)) % 8) < 2)] = (90, 60, 44)
    sheet = cv2.imread(OBJECTS + '.png', -1)[..., [2, 1, 0, 3]]
    frames = json.load(open(OBJECTS + '.json'))['frames']
    frames = frames if isinstance(frames, dict) else {f['filename']: f for f in frames}
    # Tufts, bushes and small flowers round it, by their place on the sheet.
    boxes = [f['frame'] for f in frames.values()]
    pick = lambda x0, x1, y0: [b for b in boxes if x0 <= b['x'] and b['x'] + b['w'] <= x1 and b['y'] >= y0]
    small = [b for b in boxes if b['h'] <= 12 and b['w'] <= 12]
    big = [b for b in boxes if 18 <= b['h'] <= 30 and 20 <= b['w'] <= 32 and greenish(sheet, b)]
    spots = sorted([(rng.integers(8, w - 40), rng.integers(30, h - 8), rng.random()) for _ in range(150)], key=lambda s: s[1])
    for x, y, what in spots:
        if ((x + 8 - w / 2) / 84) ** 2 + ((y - h / 2) / 52) ** 2 < 1:
            continue
        b = small[rng.integers(len(small))] if what < 0.72 else big[rng.integers(len(big))]
        p = sheet[b['y']:b['y'] + b['h'], b['x']:b['x'] + b['w']]
        y0 = y - b['h']
        if y0 < 0 or x + b['w'] > w:
            continue
        a = p[..., 3:].astype(np.float32) / 255
        spot = img[y0:y, x:x + b['w']]
        spot[:] = (p[..., :3] * a + spot * (1 - a)).astype(np.uint8)
    return np.dstack([img, np.full((h, w), 255, np.uint8)])


def greenish(sheet, b):
    p = sheet[b['y']:b['y'] + b['h'], b['x']:b['x'] + b['w']].reshape(-1, 4).astype(int)
    p = p[p[:, 3] > 200]
    return len(p) > 0 and np.mean((p[:, 1] > p[:, 0]) & (p[:, 1] >= p[:, 2])) > 0.93


def save(name, img):
    cv2.imwrite(os.path.join(HERE, name + '.png'), img[..., [2, 1, 0, 3]])


if __name__ == '__main__':
    for k in range(12):
        save(f'plant{k}', plant(k / 11))
    save('fruit_round', fruit(13, 14, 0.52))
    save('fruit_plump', fruit(20, 13, 0.64))
    save('fruit_long', fruit(27, 9, 0.62))
    save('cap', cap())
    save('flower', flower())
    save('ground', ground())
