"""Draws the walls: every piece of the wooden and of the concrete one, by which of its four neighbours it joins (1 up, 2 right,
4 down, 8 left), whole and broken, with the side's colour on it; and the health cross of who mends. Seen as the buildings are:
the floor's depth goes up the screen, and so does the height.

    python3 demos/warScene/tools/walls.py demos/warScene/img

Needs Pillow and numpy.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

CELL = 64  # px of picture a cell of the navigation: shown at half
HIGH = 44  # how high a wall is
TIP = 10  # what stands out over that
TALL = CELL + HIGH + TIP
SIDES = {'blue': (58, 112, 226), 'red': (206, 50, 40)}
UP, RIGHT, DOWN, LEFT = 1, 2, 4, 8
INK = np.array([24, 20, 18])


def smooth(rng, h, w, step):
    """Noise of patches `step` px wide, -1 to 1."""
    small = rng.random((h // step + 2, w // step + 2)).astype(np.float32)
    big = np.array(Image.fromarray((small * 255).astype(np.uint8)).resize((w + 2 * step, h + 2 * step), Image.BICUBIC), np.float32)
    return big[step // 2:step // 2 + h, step // 2:step // 2 + w] / 127.5 - 1


def outline(picture):
    solid = picture[:, :, 3] > 0
    pad = np.pad(solid, 1)
    rim = solid & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    return rim


def concrete(mask, broken, hue, rng):
    """A block as thick as a man is wide, with a cap, and a stripe of the side's."""
    thick = 34
    a, b = (CELL - thick) // 2, (CELL + thick) // 2
    floor = np.zeros((CELL, CELL), bool)
    floor[a:b, a:b] = True
    if mask & UP:
        floor[:b, a:b] = True
    if mask & DOWN:
        floor[a:, a:b] = True
    if mask & LEFT:
        floor[a:b, :b] = True
    if mask & RIGHT:
        floor[a:b, a:] = True
    # How high each place of it is: a broken one has lost pieces of its top.
    high = np.full((CELL, CELL), HIGH, int)
    if broken:
        bites = smooth(rng, CELL, CELL, 13)
        high -= np.select([bites > 0.5, bites > 0.2], [24, 11], 0)
    grain = smooth(rng, TALL, CELL, 3) * 5 + smooth(rng, TALL, CELL, 17) * 9 + (rng.random((TALL, CELL)) - 0.5) * 9
    out = np.zeros((TALL, CELL, 4), np.float32)
    top = np.array([186, 179, 162], np.float32)
    face = np.array([146, 138, 124], np.float32)
    base = TALL - CELL
    inside = np.pad(floor, 5, mode='edge')
    # From the back to the front, each place its whole height: what is nearer covers what is behind.
    for y in range(CELL):
        for x in range(CELL):
            if not floor[y, x]:
                continue
            h = high[y, x]
            foot = base + y
            shown = y == CELL - 1 or not floor[y + 1, x]
            for up in range(h):
                row = foot - up
                if not shown:
                    colour = face * 0.62
                elif up > h - 6:
                    colour = top * 0.95 if up > h - 5 else face * 0.55
                elif 17 <= up < 25 and not (broken and rng.random() < 0.3):
                    colour = np.array(hue, np.float32) * (0.86 + 0.14 * (up - 17) / 8)
                else:
                    colour = face * (1 - 0.32 * (1 - up / HIGH))
                    if x < 3 or x > CELL - 4:
                        colour = colour * 0.86
                out[row, x] = [*np.clip(colour + grain[row, x], 0, 255), 255]
            row = foot - h
            colour = top
            if h < HIGH - 2:
                colour = face * 0.9
            elif not inside[y + 1:y + 10, x + 1:x + 10].all():
                colour = top * 1.06  # its cap's edge
            elif not inside[y:y + 11, x:x + 11].all():
                colour = top * 0.84
            out[row, x] = [*np.clip(colour + grain[row, x], 0, 255), 255]
    for _ in range(6 if broken else 0):
        x, y = rng.integers(a, b), rng.integers(base + a - HIGH + 4, base + b - 6)
        for _ in range(rng.integers(8, 20)):
            if 0 <= x < CELL and 0 <= y < TALL and out[y, x, 3] > 0:
                out[y, x, :3] *= 0.5
            x += rng.integers(-1, 2)
            y += rng.integers(0, 2)
    return edge(out, mask, base)


def edge(out, mask, base):
    """Ink round it, but where it goes on into its neighbour."""
    rim = outline(out)
    if mask & LEFT:
        rim[:, 0] = False
    if mask & RIGHT:
        rim[:, -1] = False
    inner = np.pad(out[:, :, 3] > 0, ((0, 0), (1, 1)))
    inner = inner[:, :-2] & inner[:, 2:]
    if mask & UP:
        rim[:base + 2 - HIGH] &= ~inner[:base + 2 - HIGH]
    if mask & DOWN:
        rim[base + CELL - 2 - HIGH:base + CELL + 1 - HIGH] &= ~inner[base + CELL - 2 - HIGH:base + CELL + 1 - HIGH]
        rim[-1, :] = False
    out[rim, :3] = INK
    return out


def log(out, cx, foot, high, wide, rng, tint, hue=None):
    """A pole with a point, its foot at row `foot`."""
    bark = np.array([132, 88, 52], np.float32) * tint
    half = wide / 2
    for x in range(int(cx - half), int(cx + half) + 1):
        if not 0 <= x < CELL:
            continue
        off = (x - cx) / half
        if abs(off) > 1:
            continue
        light = 1.12 - 0.5 * (off * 0.5 + 0.5) - 0.28 * off * off
        tip = high + TIP * (1 - abs(off)) - 2
        for up in range(int(tip)):
            row = foot - up
            if not 0 <= row < TALL:
                continue
            colour = bark * light * (0.72 + 0.28 * min(1, up / 16))
            if up > high - 3:
                colour = np.array([206, 160, 104], np.float32) * (1.05 - 0.3 * (off * 0.5 + 0.5))
            if hue is not None and 24 <= up < 30:
                colour = np.array(hue, np.float32) * light
            elif hue is not None and 10 <= up < 13:
                colour = colour * 0.62
            if abs(off) > 0.82:
                colour = colour * 0.42
            colour = colour + (rng.random() - 0.5) * 16
            out[row, x] = [*np.clip(colour, 0, 255), 255]


def wood(mask, broken, hue, rng):
    """Poles side by side, tied with a cloth of the side's."""
    base = TALL - CELL
    middle = CELL // 2
    spots = []
    wide = 10.6
    for k in range(6):
        x = 5.4 + k * wide
        if (x < middle and mask & LEFT) or (x > middle and mask & RIGHT):
            spots.append((x, middle + 3, True))
    for k in range(6):
        y = 5 + k * 10.6
        if (y < middle - 6 and mask & UP) or (y > middle + 8 and mask & DOWN):
            spots.append((middle, y + 3, False))
    if not mask & (LEFT | RIGHT) or mask & (UP | DOWN):
        spots.append((middle, middle + 4, not mask & (UP | DOWN)))
    if mask in (LEFT, RIGHT, 0):
        spots.append((middle, middle + 4, True))
    out = np.zeros((TALL, CELL, 4), np.float32)
    for x, y, tied in sorted(spots, key=lambda s: s[1]):
        if broken and rng.random() < 0.3:
            continue
        high = HIGH - 2 + rng.integers(-3, 4) - (rng.integers(8, 24) if broken and rng.random() < 0.55 else 0)
        end = not mask & (LEFT | RIGHT) and not mask & (UP | DOWN)
        log(out, x, base + int(y), high, 15 if end or (x == middle and not tied) else wide + 0.8, rng, 0.9 + rng.random() * 0.2, hue)
    return edge(out, mask, base)


def cross():
    """What rises from whoever is healed."""
    size = 18
    out = np.zeros((size, size, 4), np.uint8)
    out[6:12, 1:17] = out[1:17, 6:12] = [20, 60, 24, 255]
    out[7:11, 2:16] = out[2:16, 7:11] = [255, 255, 255, 255]
    return out


if __name__ == '__main__':
    into = Path(sys.argv[1])
    names = [(kind, broken, mask) for kind in ('wood', 'concrete') for broken in (0, 1) for mask in range(16)]
    for side, hue in SIDES.items():
        sheet = np.zeros((TALL * 4, CELL * 16, 4), np.uint8)
        for k, (kind, broken, mask) in enumerate(names):
            draw = wood if kind == 'wood' else concrete
            picture = draw(mask, broken, hue, np.random.default_rng(100 + mask + 16 * broken))
            row, column = k // 16, k % 16
            sheet[row * TALL:(row + 1) * TALL, column * CELL:(column + 1) * CELL] = np.clip(picture, 0, 255).astype(np.uint8)
        Image.fromarray(sheet).save(into / f'walls_{side}.png')
    frames = {}
    animations = {}
    for k, (kind, broken, mask) in enumerate(names):
        name = f'{kind}{"_broken" if broken else ""}_{mask}'
        frames[name] = {
            'frame': {'x': (k % 16) * CELL, 'y': (k // 16) * TALL, 'w': CELL, 'h': TALL},
            'sourceSize': {'w': CELL, 'h': TALL}, 'spriteSourceSize': {'x': 0, 'y': 0, 'w': CELL, 'h': TALL},
        }
        animations[name] = [name]
    meta = {'image': 'walls.png', 'size': {'w': CELL * 16, 'h': TALL * 4}, 'scale': 1}
    (into / 'walls.json').write_text(json.dumps({'frames': frames, 'animations': animations, 'meta': meta}, separators=(',', ':')))
    Image.fromarray(cross()).save(into / 'sign_cross.png')
