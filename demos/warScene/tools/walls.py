"""Draws the walls: every piece of the wooden and of the concrete one, by which of its four neighbours it joins (1 up, 2 right,
4 down, 8 left), whole and broken, with the side's colour on it; the gates, across the screen and up it, at each step of going
down into the ground; and the health cross of who mends. Seen as the buildings are: the floor's depth goes up the screen, and so
does the height. With them goes how high above the floor each pixel is (walls_h.png, WeedJS's heightMap) and what floor each
piece takes (its footprint, in walls.json): what they cast is worked out from that.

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
# The scene's camera (params.js): what a px of the floor's depth, and one of height, take of the screen.
FLOOR_Y, HEIGHT_Y = 0.7364, 0.7517
# A pixel's fifth number is how many px over its foot it is drawn.
DEEP = 5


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
    out = np.zeros((TALL, CELL, DEEP), np.float32)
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
                out[row, x] = [*np.clip(colour + grain[row, x], 0, 255), 255, up]
            row = foot - h
            colour = top
            if h < HIGH - 2:
                colour = face * 0.9
            elif not inside[y + 1:y + 10, x + 1:x + 10].all():
                colour = top * 1.06  # its cap's edge
            elif not inside[y:y + 11, x:x + 11].all():
                colour = top * 0.84
            out[row, x] = [*np.clip(colour + grain[row, x], 0, 255), 255, h]
    for _ in range(6 if broken else 0):
        x, y = rng.integers(a, b), rng.integers(base + a - HIGH + 4, base + b - 6)
        for _ in range(rng.integers(8, 20)):
            if 0 <= x < CELL and 0 <= y < TALL and out[y, x, 3] > 0:
                out[y, x, :3] *= 0.5
            x += rng.integers(-1, 2)
            y += rng.integers(0, 2)
    return edge(out, mask, base)


def edge(out, mask, base, high=HIGH):
    """Ink round it, but where it goes on into its neighbour."""
    rim = outline(out)
    if mask & LEFT:
        rim[:, 0] = False
    if mask & RIGHT:
        rim[:, -1] = False
    inner = np.pad(out[:, :, 3] > 0, ((0, 0), (1, 1)))
    inner = inner[:, :-2] & inner[:, 2:]
    if mask & UP:
        rim[:base + 2 - high] &= ~inner[:base + 2 - high]
    if mask & DOWN:
        rim[base + CELL - 2 - high:base + CELL + 1 - high] &= ~inner[base + CELL - 2 - high:base + CELL + 1 - high]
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
            out[row, x] = [*np.clip(colour, 0, 255), 255, up]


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
    out = np.zeros((TALL, CELL, DEEP), np.float32)
    for x, y, tied in sorted(spots, key=lambda s: s[1]):
        if broken and rng.random() < 0.3:
            continue
        high = HIGH - 2 + rng.integers(-3, 4) - (rng.integers(8, 24) if broken and rng.random() < 0.55 else 0)
        end = not mask & (LEFT | RIGHT) and not mask & (UP | DOWN)
        log(out, x, base + int(y), high, 15 if end or (x == middle and not tied) else wide + 0.8, rng, 0.9 + rng.random() * 0.2, hue)
    return edge(out, mask, base)


# How much of a gate is over the ground at each step, shut to open; how thick its leaf is.
OPENS = (40, 30, 20, 10, 2)
LEAF = 13


def leaf(kind, along, down, hue):
    """A gate's colour `along` px from its cell's start and `down` px under its upper edge."""
    if kind == 'wood':
        plank = along % 11
        colour = np.array([150, 102, 62], np.float32) * (1.08 - 0.022 * plank)
        if plank == 0:
            return colour * 0.42
        if down < 3:
            return colour * 1.3
        if 8 <= down < 15:
            return np.array(hue, np.float32) * (1.02 - 0.02 * plank)
        if 20 <= down < 25 or 33 <= down < 37:
            return np.array([74, 76, 80], np.float32) * (1.5 if along % 22 == 6 and down in (22, 35) else 1)
        return colour * (1 - 0.006 * down)
    if down < 2:
        return np.array([196, 200, 202], np.float32)
    if down < 11:
        return np.array([226, 176, 38], np.float32) if (along + down) % 16 < 8 else np.array([38, 36, 34], np.float32)
    if 16 <= down < 23:
        return np.array(hue, np.float32) * (0.9 + 0.02 * (down - 16))
    colour = np.array([122, 130, 138], np.float32) * (1 - 0.007 * down)
    if along % 32 in (0, 1):
        return colour * 0.55
    if along % 32 == 2 or down in (12, 26):
        return colour * 1.25
    return colour * (0.72 if down in (31, 32) else 1)


def post(out, kind, cx, foot, hue, rng):
    """What a gate goes between: a thick pole, or a pillar with the side's cap."""
    if kind == 'wood':
        log(out, cx, foot, HIGH + 1, 17, rng, 0.86, hue)
        return
    wide, deep, high = 17, 13, HIGH + 5
    for up in range(high + deep):
        for x in range(cx - wide // 2, cx + wide // 2 + 1):
            row = foot - up
            if not (0 <= x < CELL and 0 <= row < TALL):
                continue
            if up >= high:
                colour = np.array(hue, np.float32) * (1.15 if up > high + 2 else 0.95)
            elif up >= high - 7:
                colour = np.array(hue, np.float32) * 0.72
            else:
                colour = np.array([158, 150, 136], np.float32) * (0.7 + 0.3 * up / high) * (0.84 if x > cx + 4 else 1)
            out[row, x] = [*np.clip(colour + (rng.random() - 0.5) * 12, 0, 255), 255, min(up, high)]


def gate(kind, upward, ends, step, hue, rng):
    """A piece of a gate: `upward`, up the screen; `ends`: 1, its first cell, and 2, its last, which have a post."""
    base = TALL - CELL
    middle = CELL // 2
    a, b = middle - LEAF // 2, middle + LEAF // 2 + 1
    high = OPENS[step]
    out = np.zeros((TALL, CELL, DEEP), np.float32)
    sunk = step == len(OPENS) - 1
    span = range(CELL)
    if upward:
        if ends & 1:
            post(out, kind, middle, base + 13, hue, rng)
        for y in span:
            for x in range(a, b):
                for up in range(high) if y == CELL - 1 else (0,):
                    out[base + y - up, x] = [*leaf(kind, x, high - up, hue) * 0.8, 255, up]
                colour = leaf(kind, y, 0 if kind == 'wood' else 5, hue) * (1.08 if x == a else 0.9 if x == b - 1 else 1)
                if sunk:
                    colour = np.array([58, 54, 50], np.float32) if a < x < b - 1 else np.array([120, 118, 112], np.float32)
                out[base + y - high, x] = [*np.clip(colour + (rng.random() - 0.5) * 10, 0, 255), 255, high]
        out = edge(out, (0 if ends & 1 else UP) | (0 if ends & 2 else DOWN), base, high)
        if ends & 2:
            over = np.zeros_like(out)
            post(over, kind, middle, base + CELL - 2, hue, rng)
            over = edge(over, 0, base)
            out = np.where(over[:, :, 3:4] > 0, over, out)
        return out
    foot = base + b
    for x in span:
        for y in range(a, b):
            colour = leaf(kind, x, 0, hue) * (0.94 if y < a + 3 else 0.8)
            if sunk:
                colour = np.array([58, 54, 50], np.float32) if a < y < b - 1 else np.array([120, 118, 112], np.float32)
            out[base + y - high, x] = [*np.clip(colour + (rng.random() - 0.5) * 10, 0, 255), 255, high]
        for up in range(high):
            colour = np.array([96, 94, 90], np.float32) if sunk else leaf(kind, x, high - up - 1, hue) * (0.78 if up < 3 else 1)
            out[foot - 1 - up, x] = [*np.clip(colour + (rng.random() - 0.5) * 12, 0, 255), 255, up]
    out = edge(out, LEFT | RIGHT, base, high)
    for on, cx in ((ends & 1, 8), (ends & 2, CELL - 9)):
        if not on:
            continue
        over = np.zeros_like(out)
        post(over, kind, cx, foot + 1, hue, rng)
        over = edge(over, 0, base)
        out = np.where(over[:, :, 3:4] > 0, over, out)
    return out


def floor_of(points):
    """A footprint for walls.json from px of the cell: floor px round its middle, y towards the camera."""
    kept = [p for k, p in enumerate(points) if p != points[k - 1]]
    return [[round(x - CELL / 2, 1), round((y - CELL / 2) / FLOOR_Y, 1)] for x, y in kept]


def wall_floor(kind, mask):
    """What floor a piece of wall takes: its middle, and an arm to each neighbour. A pole is seen from one side only: it is as deep as it is wide."""
    middle = CELL / 2
    west, east, north, south = (15, 49, 15, 49) if kind == 'concrete' else (middle - 7.5, middle + 7.5, middle - 5, middle + 4)
    left, right = 0 if mask & LEFT else west, CELL if mask & RIGHT else east
    top, bottom = (0 if kind == 'concrete' else -4) if mask & UP else north, CELL if mask & DOWN else south
    return floor_of([
        (west, top), (east, top), (east, north), (right, north), (right, south), (east, south),
        (east, bottom), (west, bottom), (west, south), (left, south), (left, north), (west, north),
    ])


def gate_floor(upward, ends):
    middle, half, wide = CELL / 2, LEAF / 2, 8.5
    if not upward:
        return floor_of([(0, middle - half), (CELL, middle - half), (CELL, middle + half), (0, middle + half)])
    first, last = ends & 1, ends & 2
    a, b = wide if first else half, wide if last else half
    return floor_of(
        [(middle - a, 0), (middle + a, 0)] + ([(middle + a, 13), (middle + half, 13)] if first else [])
        + ([(middle + half, 49), (middle + b, 49)] if last else []) + [(middle + b, CELL), (middle - b, CELL)]
        + ([(middle - b, 49), (middle - half, 49)] if last else []) + ([(middle - half, 13), (middle - a, 13)] if first else [])
    )


def cross():
    """What rises from whoever is healed."""
    size = 18
    out = np.zeros((size, size, 4), np.uint8)
    out[6:12, 1:17] = out[1:17, 6:12] = [20, 60, 24, 255]
    out[7:11, 2:16] = out[2:16, 7:11] = [255, 255, 255, 255]
    return out


if __name__ == '__main__':
    into = Path(sys.argv[1])
    pieces = []
    for kind in ('wood', 'concrete'):
        for broken in (0, 1):
            draw = wood if kind == 'wood' else concrete
            pieces += [(f'{kind}{"_broken" if broken else ""}_{mask}', draw, (mask, broken), 100 + mask + 16 * broken, wall_floor(kind, mask)) for mask in range(16)]
    for kind in ('wood', 'concrete'):
        for upward in (0, 1):
            pieces += [(f'{kind}_gate_{upward}_{ends}_{step}', gate, (kind, upward, ends, step), 300, gate_floor(upward, ends)) for ends in range(4) for step in range(len(OPENS))]
    rows = -(-len(pieces) // 16)
    for side, hue in SIDES.items():
        sheet = np.zeros((TALL * rows, CELL * 16, 4), np.uint8)
        heights = np.zeros((TALL * rows, CELL * 16), np.int32)
        for k, (_, draw, of, seed, _) in enumerate(pieces):
            picture = draw(*of, hue, np.random.default_rng(seed))
            row, column = k // 16, k % 16
            at = np.s_[row * TALL:(row + 1) * TALL, column * CELL:(column + 1) * CELL]
            sheet[at] = np.clip(picture[:, :, :4], 0, 255).astype(np.uint8)
            heights[at] = np.round(picture[:, :, 4] / HEIGHT_Y * 64) * (picture[:, :, 3] > 0)
        Image.fromarray(sheet).save(into / f'walls_{side}.png')
    # The same for both sides: R * 256 + G in 1/64 px over the floor.
    Image.fromarray(np.dstack([heights >> 8, heights & 255, heights * 0]).astype(np.uint8)).save(into / 'walls_h.png')
    frames = {
        name: {
            'frame': {'x': (k % 16) * CELL, 'y': (k // 16) * TALL, 'w': CELL, 'h': TALL},
            'sourceSize': {'w': CELL, 'h': TALL}, 'spriteSourceSize': {'x': 0, 'y': 0, 'w': CELL, 'h': TALL},
            'footprint': floor,
        } for k, (name, *_, floor) in enumerate(pieces)
    }
    meta = {'image': 'walls.png', 'size': {'w': CELL * 16, 'h': TALL * rows}, 'scale': 1}
    (into / 'walls.json').write_text(json.dumps({'frames': frames, 'animations': {name: [name] for name in frames}, 'meta': meta}, separators=(',', ':')))
    Image.fromarray(cross()).save(into / 'sign_cross.png')
