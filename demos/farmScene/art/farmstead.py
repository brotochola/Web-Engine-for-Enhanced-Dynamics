# Draws what people made: the house, the stall, the bins and the small things, and the icons of the bag. `python3 farmstead.py`,
# with numpy, opencv and Pillow. The light comes from the upper left, as on the plants (demos/ecosystemScene/art).
import os, sys
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import sheet  # noqa: E402

rng = np.random.default_rng(4)
INK = (43, 26, 30)
WOOD = [(58, 34, 28), (94, 58, 40), (130, 84, 54), (164, 112, 72), (196, 146, 98)]
WALL = [(142, 118, 96), (190, 166, 134), (218, 198, 164), (236, 220, 190), (248, 238, 214)]
ROOF = [(78, 28, 34), (118, 44, 42), (156, 64, 50), (188, 90, 62), (216, 124, 82)]
STONE = [(74, 70, 80), (104, 100, 110), (136, 132, 138), (168, 164, 164), (198, 196, 190)]
TEAL = [(22, 52, 58), (36, 82, 84), (54, 112, 108), (86, 146, 134), (130, 182, 164)]
GLASS = [(52, 78, 104), (84, 122, 148), (134, 176, 190), (196, 224, 222), (240, 250, 244)]
LEAF = [(28, 54, 34), (46, 86, 44), (76, 124, 52), (118, 162, 68), (168, 200, 96)]
IRON = [(40, 42, 54), (74, 80, 96), (116, 124, 140), (162, 172, 184), (212, 220, 226)]
BRASS = [(82, 50, 20), (142, 92, 30), (196, 142, 48), (232, 186, 84), (250, 226, 146)]
EARTH = [(38, 26, 24), (60, 42, 34), (84, 60, 44), (110, 82, 58), (138, 108, 78)]
PAPER = [(150, 128, 104), (200, 180, 148), (230, 214, 182), (244, 234, 208), (254, 250, 236)]
CLEAR = (0, 0, 0, 0)


class Page:
    def __init__(self, w, h):
        self.image = Image.new('RGBA', (w, h), CLEAR)
        self.d = ImageDraw.Draw(self.image)
        self.w, self.h = w, h

    def box(self, x, y, w, h, c):
        if w > 0 and h > 0:
            self.d.rectangle([x, y, x + w - 1, y + h - 1], fill=tuple(c))

    def poly(self, points, c):
        self.d.polygon(points, fill=tuple(c))

    def round(self, x, y, rx, ry, c):
        self.d.ellipse([x - rx, y - ry, x + rx, y + ry], fill=tuple(c))

    def line(self, points, c, wide=1):
        self.d.line(points, fill=tuple(c), width=wide)

    def frame(self, x, y, w, h, c, ink=INK):
        self.box(x, y, w, h, ink)
        self.box(x + 1, y + 1, w - 2, h - 2, c)

    def done(self, outline=True, ground=None):
        a = np.array(self.image)
        if outline:
            solid = a[..., 3] > 0
            grown = np.zeros_like(solid)
            grown[1:] |= solid[:-1]
            grown[:-1] |= solid[1:]
            grown[:, 1:] |= solid[:, :-1]
            grown[:, :-1] |= solid[:, 1:]
            a[grown & ~solid] = (*INK, 255)
        if ground is not None:
            # The shade it throws on the ground, under it.
            x, y, rx, ry = ground
            yy, xx = np.mgrid[0:self.h, 0:self.w]
            under = (np.abs((xx - x) / rx) ** 3 + np.abs((yy - y) / ry) ** 3 < 1) & (a[..., 3] == 0)
            a[under] = (20, 26, 18, 90)
        return a


def boards(p, x, y, w, h, ramp, tall=8, down=False):
    """Planks, lying or standing, each a little different."""
    n = (w if down else h) // tall + 1
    for k in range(n):
        shade = ramp[2] if rng.random() < 0.7 else ramp[3] if rng.random() < 0.6 else ramp[1]
        shade = tuple(int(c + rng.integers(-4, 5)) for c in shade)
        if down:
            at, wide = x + k * tall, min(tall, x + w - (x + k * tall))
            p.box(at, y, wide, h, shade)
            p.box(at, y, 1, h, ramp[3])
            p.box(at + wide - 1, y, 1, h, ramp[1])
        else:
            at, high = y + k * tall, min(tall, y + h - (y + k * tall))
            p.box(x, at, w, high, shade)
            p.box(x, at, w, 1, ramp[3])
            p.box(x, at + high - 1, w, 1, ramp[1])
            for _ in range(max(1, w // 60)):
                cut = x + int(rng.integers(4, max(5, w - 4)))
                p.box(cut, at, 1, high, ramp[1])


def shingles(p, left, right, top, bottom, ramp, lean=0):
    """A slope of the roof: rows of shingles, wider at the foot by `lean`."""
    rows = (bottom - top) // 9
    for r in range(rows + 1):
        y = top + r * 9
        t = (y - top) / max(1, bottom - top)
        x0, x1 = int(left - lean * t), int(right + lean * t)
        x = x0 - (r % 2) * 7
        light = 0.35 - 0.5 * t
        while x < x1:
            wide = 14
            k = 2 + int(np.clip(np.round(light + rng.normal(0, 0.55)), -1, 1))
            a, b = max(x, x0), min(x + wide, x1)
            high = min(9, bottom - y)
            if b > a and high > 0:
                p.box(a, y, b - a, high, ramp[k])
                p.box(a, y, b - a, 1, ramp[min(4, k + 1)])
                p.box(b - 1, y + 1, 1, high - 1, ramp[max(0, k - 1)])
                p.box(a, y + high - 2, b - a, 1, ramp[max(0, k - 1)])
                p.box(a, y + high - 1, b - a, 1, ramp[0])
            x += wide


def window(p, x, y, w, h, shutters=True):
    if shutters:
        for sx in (x - 11, x + w + 1):
            p.frame(sx, y - 1, 10, h + 2, TEAL[2])
            for k in range(y + 2, y + h - 1, 4):
                p.box(sx + 2, k, 6, 1, TEAL[3])
                p.box(sx + 2, k + 1, 6, 1, TEAL[1])
    p.frame(x - 1, y - 2, w + 2, h + 4, WALL[4])
    p.box(x + 1, y, w - 2, h, GLASS[0])
    p.box(x + 1, y, w - 2, h // 2, GLASS[1])
    p.poly([(x + 3, y + h - 3), (x + 9, y + 1), (x + 13, y + 1), (x + 7, y + h - 3)], GLASS[2])
    p.box(x + w // 2 - 1, y, 2, h, WALL[3])
    p.box(x + 1, y + h // 2 - 1, w - 2, 2, WALL[3])
    p.box(x - 3, y + h + 1, w + 6, 3, WOOD[3])
    p.box(x - 3, y + h + 3, w + 6, 1, WOOD[0])


def flowers(p, x, y, w):
    p.frame(x, y, w, 7, WOOD[2])
    for k in range(x + 1, x + w - 1, 3):
        h = int(rng.integers(3, 7))
        p.box(k, y - h + 2, 3, h, LEAF[int(rng.integers(1, 4))])
        p.box(k + 1, y - h, 2, 2, [(224, 92, 110), (248, 214, 110), (246, 244, 236), (180, 120, 200)][int(rng.integers(0, 4))])


def house():
    W, H = 268, 262
    p = Page(W, H)
    x0, x1, floor = 26, 242, 250
    wall = 166
    # The chimney, behind the roof.
    p.box(190, 14, 26, 60, STONE[2])
    for r in range(8):
        for c in range(-1, 3):
            a = 190 + c * 10 + (r % 2) * 5
            p.box(max(190, a), 18 + r * 7, min(9, 216 - max(190, a)), 6, STONE[1 + int(rng.integers(0, 3))])
    p.box(187, 10, 32, 7, STONE[3])
    p.box(187, 15, 32, 2, STONE[1])
    # The walls and what they stand on.
    boards(p, x0, wall, x1 - x0, floor - wall - 12, WALL, 9)
    for k in range(x0, x1, 13):
        p.box(k, floor - 12, min(12, x1 - k), 12, STONE[1 + int(rng.integers(0, 3))])
        p.box(k, floor - 12, min(12, x1 - k), 1, STONE[4])
    for x in (x0, x1 - 7):
        p.box(x, wall, 7, floor - wall, WOOD[2])
        p.box(x, wall, 1, floor - wall, WOOD[3])
        p.box(x + 6, wall, 1, floor - wall, WOOD[0])
    # The roof, and what it shades.
    shingles(p, 34, 234, 40, 172, ROOF, 24)
    p.box(32, 36, 204, 6, ROOF[4])
    p.box(32, 40, 204, 2, ROOF[1])
    p.box(10, 172, 248, 5, WOOD[3])
    p.box(10, 175, 248, 2, WOOD[1])
    shade = np.array(p.image)
    band = shade[177:186, x0:x1]
    band[..., :3] = (band[..., :3] * 0.72).astype(np.uint8)
    p.image = Image.fromarray(shade)
    p.d = ImageDraw.Draw(p.image)
    # A window in the roof.
    p.poly([(62, 118), (82, 88), (106, 88), (126, 118)], ROOF[2])
    p.poly([(62, 118), (82, 88), (85, 88), (67, 118)], ROOF[4])
    p.box(62, 116, 65, 3, WOOD[1])
    p.box(72, 118, 45, 30, WALL[2])
    p.box(72, 118, 45, 4, WALL[0])
    window(p, 84, 124, 21, 19, False)
    # The door, under its own little roof.
    p.box(110, 190, 48, 60, WOOD[1])
    p.box(113, 194, 42, 56, INK)
    boards(p, 114, 195, 40, 55, TEAL, 8, True)
    p.frame(125, 201, 18, 14, GLASS[1])
    p.box(127, 203, 5, 9, GLASS[2])
    p.box(133, 202, 2, 12, TEAL[1])
    p.box(147, 224, 4, 4, BRASS[3])
    p.box(147, 227, 4, 1, BRASS[1])
    for r in range(3):
        shingles(p, 104 - r * 2, 164 + r * 2, 178 + r * 5, 178 + r * 5 + 7, ROOF)
    p.box(98, 192, 72, 3, WOOD[2])
    p.box(98, 194, 72, 1, INK)
    # The windows.
    window(p, 50, 199, 34, 26)
    flowers(p, 48, 229, 38)
    window(p, 184, 199, 34, 26)
    flowers(p, 182, 229, 38)
    # The step, and a lamp by the door.
    p.box(106, 250, 56, 6, STONE[3])
    p.box(106, 254, 56, 2, STONE[1])
    p.box(166, 204, 6, 9, BRASS[3])
    p.box(167, 206, 4, 5, (255, 236, 170))
    p.box(165, 202, 8, 2, IRON[1])
    return p.done(ground=(134, 250, 122, 11)), (134, 250)


def panes():
    """The windows of the house by night, over them: a light is on."""
    p = Page(268, 270)
    warm = [(214, 140, 62), (246, 190, 92), (255, 226, 146)]
    for x, y, w, h in ((50, 199, 34, 26), (184, 199, 34, 26), (84, 124, 21, 19)):
        p.box(x + 1, y, w - 2, h, warm[1])
        p.box(x + 1, y + h - 5, w - 2, 5, warm[0])
        p.box(x + 1, y, w - 2, h // 3, warm[2])
        p.box(x + w // 2 - 1, y, 2, h, WALL[1])
        p.box(x + 1, y + h // 2 - 1, w - 2, 2, WALL[1])
    p.box(126, 202, 16, 12, warm[1])
    p.box(133, 202, 2, 12, TEAL[1])
    p.box(167, 206, 4, 5, (255, 244, 200))
    # Next to nothing, above the roof: the engine sorts a picture by its foot and a tenth of its height, and this one goes over the house's.
    p.box(134, 0, 1, 1, (0, 0, 0, 2))
    return p.done(outline=False), (134, 250)


def bulb():
    p = Page(26, 78)
    p.box(8, 10, 10, 11, (255, 224, 140))
    p.box(9, 11, 8, 8, (255, 250, 214))
    p.box(12, 9, 2, 13, IRON[1])
    p.box(13, 77, 1, 1, (0, 0, 0, 2))
    return p.done(outline=False), (13, 71)


def stall():
    W, H = 160, 136
    p = Page(W, H)
    x0, x1, floor = 14, 146, 124
    for x in (x0 + 2, x1 - 8):
        p.box(x, 40, 6, floor - 40, WOOD[2])
        p.box(x, 40, 1, floor - 40, WOOD[3])
    # The awning.
    for k in range(11):
        a = x0 - 6 + k * 13
        c = (206, 78, 66) if k % 2 == 0 else (244, 234, 212)
        d = tuple(int(v * 0.78) for v in c)
        p.poly([(a + 6 - k, 14), (a + 18 - k, 14), (a + 12, 46), (a, 46)], c) if False else p.box(a, 14, 13, 34, c)
        p.box(a, 40, 13, 8, d)
        p.round(a + 6, 48, 6, 5, d)
        p.box(a, 14, 13, 2, tuple(min(255, v + 20) for v in c))
    p.box(x0 - 6, 11, 143, 4, WOOD[3])
    # The counter, with what there is on it.
    boards(p, x0, 92, x1 - x0, floor - 92, WOOD, 11, True)
    p.box(x0 - 3, 84, x1 - x0 + 6, 9, WOOD[4])
    p.box(x0 - 3, 91, x1 - x0 + 6, 2, WOOD[0])
    goods = [((232, 122, 40), 5), ((112, 58, 128), 4), ((214, 56, 54), 3), ((240, 206, 90), 4), ((120, 170, 70), 4)]
    for k, (c, r) in enumerate(goods):
        x = x0 + 4 + k * 26
        p.frame(x, 74, 22, 12, WOOD[3])
        for j in range(4):
            cx, cy = x + 4 + j * 5, 73 - (j % 2) * 2
            p.round(cx, cy, r - 1, r - 1, c)
            p.box(cx - 1, cy - 2, 1, 1, tuple(min(255, v + 60) for v in c))
        p.box(x + 1, 78, 20, 1, WOOD[4])
        p.box(x + 1, 82, 20, 2, WOOD[1])
    p.frame(x0 + 48, 98, 36, 16, PAPER[2])
    for y, w in ((102, 26), (106, 20), (110, 24)):
        p.box(x0 + 53, y, w, 1, PAPER[0])
    return p.done(ground=(80, 124, 76, 8)), (80, 124)


def crate():
    p = Page(56, 54)
    boards(p, 6, 22, 44, 26, WOOD, 8)
    for x in (6, 45):
        p.box(x, 20, 5, 28, WOOD[3])
        p.box(x + 4, 20, 1, 28, WOOD[1])
    p.poly([(4, 22), (10, 8), (46, 8), (52, 22)], WOOD[3])
    for k in range(4):
        p.line([(4 + k * 2, 21 - k * 4), (52 - k * 2, 21 - k * 4)], WOOD[4] if k % 2 else WOOD[2])
    p.box(4, 21, 48, 2, WOOD[1])
    p.round(28, 34, 7, 7, BRASS[1])
    p.round(28, 34, 6, 6, BRASS[3])
    p.box(27, 30, 2, 9, BRASS[1])
    p.box(25, 32, 3, 2, BRASS[1])
    p.box(28, 36, 3, 2, BRASS[1])
    return p.done(ground=(29, 47, 26, 5)), (28, 47)


def heap(full):
    p = Page(74, 62)
    p.poly([(10, 44), (18, 22 if full else 32), (36, 14 if full else 28), (56, 22 if full else 32), (64, 44)], EARTH[1])
    for _ in range(150 if full else 70):
        x, y = int(rng.integers(12, 62)), int(rng.integers(16 if full else 30, 44))
        if p.image.getpixel((x, y))[3]:
            p.box(x, y, int(rng.integers(1, 4)), 1, [EARTH[0], EARTH[2], EARTH[3], LEAF[1], LEAF[2], (150, 116, 60)][int(rng.integers(0, 6))])
    for y in (34, 42, 50):
        p.box(6, y, 62, 6, WOOD[2])
        p.box(6, y, 62, 1, WOOD[4])
        p.box(6, y + 5, 62, 1, WOOD[0])
    for x in (6, 34, 62):
        p.box(x, 28, 6, 28, WOOD[3])
        p.box(x, 28, 6, 1, WOOD[4])
        p.box(x + 5, 28, 1, 28, WOOD[1])
    return p.done(ground=(38, 55, 34, 6)), (37, 55)


def pit():
    p = Page(54, 40)
    p.round(27, 24, 19, 10, EARTH[0])
    for a, b in (((14, 26), (38, 18)), ((16, 18), (40, 27))):
        p.line([a, b], WOOD[0], 6)
        p.line([a, b], WOOD[2], 4)
        p.line([(a[0], a[1] - 1), (b[0], b[1] - 1)], WOOD[3], 1)
    for k in range(13):
        t = k / 13 * 2 * np.pi
        x, y = 27 + 20 * np.cos(t), 24 + 10.5 * np.sin(t)
        c = STONE[1 + int(rng.integers(0, 3))]
        p.round(x, y, 4, 3.4, INK)
        p.round(x, y, 3.2, 2.6, c)
        p.box(int(x) - 1, int(y) - 2, 2, 1, STONE[4])
    return p.done(ground=(27, 27, 25, 9)), (27, 34)


def board():
    p = Page(78, 74)
    for x in (12, 60):
        p.box(x, 18, 6, 50, WOOD[2])
        p.box(x, 18, 1, 50, WOOD[4])
        p.box(x + 5, 18, 1, 50, WOOD[0])
    p.box(6, 14, 66, 36, WOOD[1])
    boards(p, 9, 17, 60, 30, WOOD, 10)
    p.poly([(2, 14), (10, 4), (68, 4), (76, 14)], ROOF[2])
    p.box(8, 6, 62, 2, ROOF[3])
    p.box(2, 13, 74, 2, ROOF[0])
    for x, y, w, h, t in ((14, 20, 15, 20, 0), (33, 19, 13, 16, 1), (50, 22, 15, 19, 2)):
        p.box(x + 1, y + 1, w, h, WOOD[0])
        p.box(x, y, w, h, PAPER[3 - t % 2])
        for k in range(y + 5, y + h - 2, 3):
            p.box(x + 2, k, w - 4 - (k % 2) * 3, 1, PAPER[0])
        p.box(x + w // 2, y + 1, 2, 2, (206, 70, 60))
    return p.done(ground=(39, 67, 34, 5)), (39, 67)


def sprinkler():
    p = Page(26, 34)
    p.box(11, 10, 4, 18, BRASS[2])
    p.box(11, 10, 1, 18, BRASS[4])
    p.box(6, 26, 14, 4, IRON[2])
    p.box(6, 26, 14, 1, IRON[4])
    p.box(4, 6, 18, 4, BRASS[3])
    p.box(4, 6, 18, 1, BRASS[4])
    p.box(3, 7, 2, 4, IRON[2])
    p.box(21, 7, 2, 4, IRON[2])
    p.round(13, 5, 3, 3, (206, 70, 60))
    return p.done(ground=(13, 29, 11, 3.5)), (13, 30)


def scarecrow():
    p = Page(60, 82)
    p.box(28, 30, 5, 46, WOOD[2])
    p.box(28, 30, 1, 46, WOOD[4])
    p.box(6, 34, 48, 4, WOOD[2])
    p.box(6, 34, 48, 1, WOOD[4])
    cloth = [(98, 34, 40), (150, 52, 50), (190, 82, 66)]
    p.poly([(10, 31), (50, 31), (50, 41), (42, 42), (43, 60), (18, 60), (18, 42), (10, 41)], cloth[1])
    p.poly([(10, 31), (50, 31), (50, 33), (10, 33)], cloth[2])
    for y in (45, 52):
        p.box(19, y, 24, 2, cloth[0])
    p.frame(23, 46, 7, 7, (70, 100, 146))
    for x in (6, 50):
        for k in range(4):
            p.box(x + k, 38 + (k % 2) * 2, 1, 5, BRASS[3])
    for k in range(19, 42, 3):
        p.box(k, 60, 2, 3 + k % 4, BRASS[3])
    p.round(30, 21, 9, 9, PAPER[2])
    p.round(28, 19, 6, 6, PAPER[3])
    p.box(26, 20, 2, 2, INK)
    p.box(33, 20, 2, 2, INK)
    p.line([(26, 25), (29, 27), (32, 27), (35, 25)], INK)
    p.poly([(15, 15), (45, 15), (42, 12), (38, 11), (35, 3), (26, 2), (23, 11), (18, 12)], BRASS[2])
    p.box(23, 10, 15, 3, (98, 34, 40))
    p.line([(17, 14), (43, 14)], BRASS[3])
    return p.done(ground=(30, 75, 18, 4)), (30, 75)


def lamp():
    p = Page(26, 78)
    p.box(11, 20, 5, 50, WOOD[2])
    p.box(11, 20, 1, 50, WOOD[4])
    p.box(15, 20, 1, 50, WOOD[0])
    p.box(6, 8, 14, 15, IRON[1])
    p.box(8, 10, 10, 11, (255, 232, 160))
    p.box(8, 10, 10, 3, (255, 250, 220))
    p.box(12, 8, 2, 15, IRON[1])
    p.poly([(4, 9), (13, 1), (22, 9)], IRON[2])
    p.box(8, 68, 11, 4, STONE[2])
    return p.done(ground=(13, 71, 11, 3.5)), (13, 71)


def well():
    p = Page(66, 92)
    for x in (12, 48):
        p.box(x, 24, 6, 44, WOOD[2])
        p.box(x, 24, 1, 44, WOOD[4])
        p.box(x + 5, 24, 1, 44, WOOD[0])
    p.box(14, 30, 38, 4, WOOD[3])
    p.box(14, 33, 38, 1, WOOD[0])
    p.box(32, 34, 1, 16, PAPER[1])
    p.box(28, 48, 10, 9, WOOD[2])
    p.box(28, 48, 10, 2, IRON[3])
    shingles(p, 12, 54, 6, 26, ROOF, 7)
    p.box(10, 4, 46, 3, ROOF[4])
    p.round(33, 62, 25, 9, STONE[1])
    p.round(33, 61, 21, 6, (30, 54, 74))
    p.round(30, 62, 13, 3, (70, 122, 144))
    for r in range(3):
        for c in range(6):
            a = 8 + c * 10 - (r % 2) * 5
            left, right = max(8, a), min(58, a + 9)
            if right > left:
                p.box(left, 64 + r * 7 + (2 if left > 18 and right < 50 else 0), right - left, 6, STONE[1 + int(rng.integers(0, 3))])
                p.box(left, 64 + r * 7 + (2 if left > 18 and right < 50 else 0), right - left, 1, STONE[4])
    return p.done(ground=(33, 84, 30, 6)), (33, 84)


def stump():
    p = Page(40, 30)
    p.round(20, 20, 13, 6, WOOD[1])
    p.box(7, 11, 27, 9, WOOD[1])
    for x in range(8, 33, 4):
        p.box(x, 12, 2, 11, WOOD[2])
    p.round(20, 11, 13, 6, WOOD[4])
    p.round(20, 11, 9, 4, WOOD[3])
    p.round(20, 11, 5, 2, WOOD[4])
    return p.done(ground=(20, 22, 18, 5)), (20, 22)


def fence():
    p = Page(60, 40)
    for y in (14, 24):
        p.box(4, y, 52, 5, WOOD[3])
        p.box(4, y, 52, 1, WOOD[4])
        p.box(4, y + 4, 52, 1, WOOD[0])
    for x in (6, 28, 49):
        p.box(x, 8, 6, 26, WOOD[2])
        p.box(x, 8, 1, 26, WOOD[4])
        p.box(x + 5, 8, 1, 26, WOOD[0])
        p.box(x, 7, 6, 2, WOOD[4])
    return p.done(ground=(30, 33, 28, 4)), (30, 33)


# The icons, 32 px a side.
def icon(draw):
    p = Page(32, 32)
    draw(p)
    return p.done(), (16, 29)


def shaft(p, a, b, ramp=WOOD, wide=4):
    p.line([a, b], ramp[1], wide)
    p.line([(a[0] - 1, a[1] - 1), (b[0] - 1, b[1] - 1)], ramp[3], max(1, wide - 2))


def i_hoe(p):
    shaft(p, (6, 27), (22, 8))
    p.poly([(16, 4), (24, 3), (29, 12), (26, 14), (21, 8), (16, 8)], IRON[2])
    p.line([(17, 5), (24, 4), (28, 11)], IRON[4])


def i_can(p):
    p.box(9, 13, 14, 14, IRON[2])
    p.box(9, 13, 3, 14, IRON[3])
    p.box(20, 13, 3, 14, IRON[1])
    p.box(8, 12, 16, 2, IRON[4])
    p.line([(23, 23), (29, 13)], IRON[1], 4)
    p.line([(23, 21), (28, 13)], IRON[3], 2)
    p.box(26, 9, 5, 4, IRON[3])
    p.line([(9, 24), (4, 20), (4, 12), (9, 9), (18, 8), (20, 12)], IRON[1], 2)


def i_scythe(p):
    shaft(p, (8, 29), (20, 5))
    p.poly([(20, 3), (12, 4), (5, 9), (2, 16), (8, 11), (14, 8), (21, 8)], IRON[3])
    p.line([(20, 4), (12, 5), (5, 10)], IRON[4])


def i_axe(p):
    shaft(p, (7, 28), (20, 6))
    p.poly([(16, 4), (22, 2), (29, 6), (30, 14), (24, 13), (19, 11)], IRON[2])
    p.poly([(27, 5), (30, 6), (31, 14), (28, 14)], IRON[4])


def i_lens(p):
    shaft(p, (6, 28), (13, 20), WOOD, 5)
    p.round(19, 12, 10, 10, BRASS[2])
    p.round(19, 12, 8, 8, GLASS[2])
    p.round(19, 12, 7, 7, GLASS[3])
    p.poly([(14, 14), (19, 7), (22, 7), (16, 16)], GLASS[4])


def i_pouch(p):
    p.poly([(8, 12), (24, 12), (27, 24), (22, 29), (10, 29), (5, 24)], WOOD[3])
    p.poly([(8, 12), (12, 12), (10, 29), (5, 24)], WOOD[4])
    p.box(8, 9, 16, 4, WOOD[2])
    p.box(8, 12, 16, 2, (206, 70, 60))
    p.round(16, 21, 4, 5, LEAF[2])
    p.round(15, 20, 2, 3, LEAF[4])


def i_packet(p):
    p.box(6, 4, 20, 25, PAPER[2])
    p.box(6, 4, 3, 25, PAPER[4])
    p.box(6, 4, 20, 4, PAPER[1])
    p.box(6, 7, 20, 1, PAPER[0])


def i_compost(p):
    p.poly([(4, 28), (8, 16), (16, 10), (24, 16), (28, 28)], EARTH[1])
    for x, y, c in ((10, 20, 3), (15, 14, 2), (20, 19, 3), (13, 24, 2), (23, 25, 3), (17, 22, 0), (8, 25, 0)):
        p.box(x, y, 3, 2, EARTH[c])
    p.line([(16, 11), (16, 4)], LEAF[2], 2)
    p.poly([(16, 6), (22, 2), (23, 6), (17, 8)], LEAF[3])
    p.poly([(16, 7), (9, 4), (9, 8), (15, 9)], LEAF[2])


def i_sack(tone, mark):
    def draw(p):
        p.poly([(7, 10), (25, 10), (28, 20), (26, 29), (6, 29), (4, 20)], PAPER[1])
        p.poly([(7, 10), (11, 10), (9, 29), (6, 29), (4, 20)], PAPER[3])
        p.box(8, 6, 16, 5, PAPER[2])
        p.box(8, 10, 16, 2, WOOD[2])
        p.round(16, 20, 6, 5, tone)
        p.box(12, 17, 4, 2, mark)
    return draw


def i_wood(p):
    for y, x in ((20, 3), (20, 15), (11, 9)):
        p.box(x + 4, y, 11, 9, WOOD[2])
        p.box(x + 4, y, 11, 2, WOOD[3])
        p.box(x + 4, y + 8, 11, 1, WOOD[0])
        p.round(x + 4, y + 4, 4, 4, WOOD[4])
        p.round(x + 4, y + 4, 2, 2, WOOD[3])


def i_greens(p):
    for k, (a, b) in enumerate((((16, 28), (5, 8)), ((16, 28), (11, 4)), ((16, 28), (18, 3)), ((16, 28), (24, 6)), ((16, 28), (28, 13)))):
        p.line([a, b], LEAF[1 + k % 3], 4)
        p.line([a, b], LEAF[2 + k % 3], 1)
    p.box(11, 20, 11, 4, WOOD[3])
    p.box(11, 23, 11, 1, WOOD[1])


def i_hand(p):
    c, d = (236, 178, 129), (208, 131, 88)
    p.box(10, 14, 13, 12, c)
    for x, y in ((10, 6), (13, 4), (17, 4), (20, 7)):
        p.box(x, y, 3, 12, c)
        p.box(x + 2, y + 1, 1, 10, d)
    p.poly([(10, 20), (4, 14), (6, 12), (11, 17)], c)
    p.box(12, 25, 10, 5, (62, 88, 134))


def i_egg(p):
    p.round(16, 18, 9, 9, PAPER[2])
    p.round(16, 14, 7, 8, PAPER[2])
    p.round(14, 14, 5, 7, PAPER[4])
    p.box(20, 20, 2, 2, PAPER[1])
    p.box(15, 23, 2, 1, PAPER[1])


def i_wool(p):
    for x, y, r in ((10, 18, 6), (17, 13, 7), (23, 19, 6), (16, 22, 7)):
        p.round(x, y, r, r, PAPER[2])
    for x, y, r in ((9, 16, 4), (16, 11, 5), (22, 17, 4), (15, 20, 5)):
        p.round(x, y, r, r - 1, PAPER[4])
    p.line([(8, 24), (12, 27), (20, 27)], PAPER[1])


def i_coin(p):
    p.round(16, 16, 11, 11, BRASS[1])
    p.round(16, 16, 9, 9, BRASS[3])
    p.round(14, 13, 5, 4, BRASS[4])
    p.box(15, 10, 3, 13, BRASS[1])


frames = {
    'house': house(), 'stall': stall(), 'crate': crate(), 'heap': heap(False), 'heapFull': heap(True), 'pit': pit(), 'board': board(),
    'sprinkler': sprinkler(), 'scarecrow': scarecrow(), 'lamp': lamp(), 'panes': panes(), 'bulb': bulb(), 'well': well(), 'stump': stump(), 'fence': fence(),
    'iHoe': icon(i_hoe), 'iCan': icon(i_can), 'iScythe': icon(i_scythe), 'iAxe': icon(i_axe), 'iLens': icon(i_lens), 'iPouch': icon(i_pouch), 'iPacket': icon(i_packet),
    'iCompost': icon(i_compost), 'iAsh': icon(i_sack((150, 146, 146), (208, 206, 204))), 'iLime': icon(i_sack((240, 238, 226), (255, 255, 255))),
    'iWood': icon(i_wood), 'iGreens': icon(i_greens), 'iHand': icon(i_hand), 'iCoin': icon(i_coin), 'iEgg': icon(i_egg), 'iWool': icon(i_wool),
}
print(sheet.save(frames, os.path.join(HERE, '../img'), 'farmstead', 512))
