# Draws the field's pictures (python3 draw.py): the plants of One Plant, and its fruits at five sizes. A fruit's green cap is on
# the plant's picture (one for each number of fruits), and its place is left empty on the fruit's: so a fruit is one sprite,
# all of the tint of its genes.
import json, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '../../onePlantScene/img'))
import draw as one  # noqa: E402

SIDE, FOOT = one.SIDE, one.FOOT
# plant.js has the same places: from the foot.
HANG = [(-13, -23), (12, -27), (3, -18), (-21, -17), (20, -19), (-5, -33)]
SIZES = [0.42, 0.55, 0.68, 0.8, 0.95]
SHAPES = [(13, 14, 0.52), (20, 13, 0.64), (27, 9, 0.62)]
MOST = len(HANG)


def paste(img, picture, x, y):
    """The picture's upper left corner at (x, y)."""
    h, w = picture.shape[:2]
    for yy in range(max(0, -y), min(h, SIDE - y)):
        for xx in range(max(0, -x), min(w, SIDE - x)):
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


def caps(img, n, big):
    c = CAPS[big]
    for x, y in HANG[:n]:
        paste(img, c, 32 + x - c.shape[1] // 2, FOOT + y - (3 if big else 2))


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


def tile(side=256):
    """Turned earth, the same at its opposite edges."""
    rng = np.random.default_rng(3)
    def noise(cells):
        import cv2
        small = rng.random((cells, cells)).astype(np.float32)
        wrapped = np.tile(small, (3, 3))
        return cv2.resize(wrapped, (side * 3, side * 3), interpolation=cv2.INTER_CUBIC)[side:2 * side, side:2 * side]
    img = np.zeros((side, side, 3), np.uint8)
    img[:] = (112, 76, 52)
    img[noise(26) > 0.56] = (124, 85, 58)
    yy = np.mgrid[0:side, 0:side][0]
    img[((yy + (noise(16) * 6).astype(int)) % 16) < 2] = (94, 63, 46)
    grass = noise(8) * 0.6 + noise(24) * 0.4
    img[grass > 0.62] = (84, 118, 58)
    img[grass > 0.66] = (98, 140, 64)
    return np.dstack([img, np.full((side, side), 255, np.uint8)])


frames = {}
for k in range(12):
    frames[f'plant{k}'] = one.plant(k / 11)
for n in range(1, MOST + 1):
    for big in (False, True):
        img = one.plant(1)
        caps(img, n, big)
        frames[f'with{n}{"b" if big else "s"}'] = img
for shape in range(3):
    for s, size in enumerate(SIZES):
        frames[f'fruit{shape}{s}'] = fruit(shape, size)
frames['flower'] = one.flower()[1:12, 1:12]

# Packed in rows, each cut to what is drawn of it.
WIDE = 512
cut = {}
for name, img in frames.items():
    ys, xs = np.nonzero(img[..., 3])
    cut[name] = tuple(map(int, (xs.min(), ys.min(), xs.max() + 1 - xs.min(), ys.max() + 1 - ys.min())))
order = sorted(frames, key=lambda name: -cut[name][3])
x = y = row = 0
places = {}
for name in order:
    _, _, w, h = cut[name]
    if x + w > WIDE:
        x, y, row = 0, y + row + 1, 0
    places[name] = (x, y)
    x += w + 1
    row = max(row, h)
sheet = np.zeros((y + row, WIDE, 4), np.uint8)
data = {'frames': {}, 'animations': {}, 'meta': {'image': 'field.png', 'size': {'w': WIDE, 'h': int(y + row)}, 'scale': 1}}
for name in frames:
    (px, py), (cx, cy, w, h) = places[name], cut[name]
    sheet[py:py + h, px:px + w] = frames[name][cy:cy + h, cx:cx + w]
    data['frames'][name] = {
        'frame': {'x': px, 'y': py, 'w': w, 'h': h}, 'rotated': False, 'trimmed': True,
        'spriteSourceSize': {'x': cx, 'y': cy, 'w': w, 'h': h}, 'sourceSize': {'w': frames[name].shape[1], 'h': frames[name].shape[0]},
    }
    data['animations'][name] = [name]
one.HERE = HERE
one.save('field', sheet)
one.save('earth', tile())
json.dump(data, open(os.path.join(HERE, 'field.json'), 'w'), separators=(',', ':'))
