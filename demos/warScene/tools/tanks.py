"""How high above the floor each pixel of the tanks is (apc_h.png, turret_*_h.png: WeedJS's heightMap), so that the renderer knows
what stands before what: a tank by a wall, a man between two tanks.

    python3 demos/warScene/tools/tanks.py demos/warScene/img

A sheet shows its thing from sixteen sides, all from 30 degrees over the floor. So its shape is what is left of a block when all
that falls out of any of the sixteen outlines is cut away; and a pixel's height is that of the first thing its line of sight meets.
Seen from so low, a flat roof comes out as a tent: the outline from the side says where the roof ends, and it is cut there.
Prints how much of each picture its shape covers. Needs Pillow and numpy.
"""
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

CELL = 144
# The point of the floor the vehicle stands on, in each cell.
AT_X, AT_Y = 70, 84
# What a px of the floor's depth, and one of height, take of the picture; and of the scene (params.js).
ART_FLOOR, ART_HEIGHT = 0.5, np.sqrt(0.75)
SCENE_HEIGHT = 0.7517
# The block: px round the point, and up.
REACH, TALL = 76, 80
WAYS = 16
# Over the hull's own height at the same pixel, a turret is at least this much higher; and what it shows stands at least this many px
# of the picture before the hull's point. The pixels of the hull's very edge have no height, so they stand at that point: its ink
# would be drawn over the back of the turret. Nobody can be there, in the hull, for whom it would be wrong.
OVER = 3
BEFORE = 2


def turned(row):
    """Which way row `row` of a sheet points: they go against the clock, and the seventh is east."""
    return (6 - row) * 2 * np.pi / WAYS


def carve(solids):
    """What the sixteen outlines leave of the block: [along, across, up]."""
    span = np.arange(-REACH, REACH + 1, dtype=np.float32)
    up = np.arange(TALL, dtype=np.float32)
    along, across, high = np.meshgrid(span, span, up, indexing='ij')
    left = np.ones(along.shape, bool)
    for row, solid in enumerate(solids):
        c, s = np.cos(turned(row)), np.sin(turned(row))
        x = np.round(AT_X + along * c - across * s).astype(int)
        y = np.round(AT_Y + (along * s + across * c) * ART_FLOOR - high * ART_HEIGHT).astype(int)
        inside = (x >= 0) & (x < CELL) & (y >= 0) & (y < CELL)
        left &= inside
        left[inside] &= solid[y[inside], x[inside]]
    # From the side, the far edge of the roof is the top of the outline: a tent's ridge touches it too, but the roof is lowest.
    side = solids[6]
    for a in range(len(span)):
        column = side[:, int(np.clip(AT_X + span[a], 0, CELL - 1))]
        if not column.any():
            continue
        top = AT_Y - np.argmax(column)
        for h in range(TALL):
            wide = np.abs(span[left[a, :, h]]).max(initial=-1)
            if wide >= 0 and wide * ART_FLOOR + h * ART_HEIGHT >= top - 1.2:
                left[a, :, h + 1:] = False
                break
    return left


def heights(shape, row, solid):
    """The height of what each pixel of `row`'s picture shows, px of the art; and how much of it the shape covers."""
    c, s = np.cos(turned(row)), np.sin(turned(row))
    y, x = np.nonzero(solid)
    out = np.full(len(x), -1.0)
    for h in np.arange(TALL - 1, -0.25, -0.5):
        fx = x - AT_X
        fy = (y - AT_Y + h * ART_HEIGHT) / ART_FLOOR
        a = np.round(fx * c + fy * s).astype(int) + REACH
        b = np.round(-fx * s + fy * c).astype(int) + REACH
        inside = (a >= 0) & (a <= 2 * REACH) & (b >= 0) & (b <= 2 * REACH) & (out < 0)
        met = np.zeros(len(x), bool)
        met[inside] = shape[a[inside], b[inside], int(round(h - 0.01))]
        out[met] = h
    found = out >= 0
    # The few that no line met take the nearest one's.
    for k in np.nonzero(~found)[0]:
        out[k] = out[found][np.argmin((x[found] - x[k]) ** 2 + (y[found] - y[k]) ** 2)] if found.any() else 0
    picture = np.zeros((CELL, CELL))
    picture[y, x] = out
    return picture, found.mean() if len(found) else 1


def measure(sheet):
    """The heights of a whole sheet, by [row, column] of its cells."""
    solid = np.array(Image.open(sheet).convert('RGBA'))[:, :, 3] >= 128
    columns = solid.shape[1] // CELL
    out = np.zeros((WAYS, columns, CELL, CELL))
    covered = []
    for column in range(columns):
        cells = [solid[r * CELL:(r + 1) * CELL, column * CELL:(column + 1) * CELL] for r in range(WAYS)]
        # The hull's columns are its wheels turning: one outline. A turret's are its shots.
        if column == 0 or not sheet.name.startswith('apc'):
            shape = carve(cells)
        for row in range(WAYS):
            out[row, column], part = heights(shape, row, cells[row])
            covered.append(part)
    print(f'{sheet.name}: its shape covers {100 * np.mean(covered):.1f} % of the pictures, {100 * min(covered):.1f} % of the worst; up to {out.max():.0f} px high')
    return out


def write(cells, path):
    """R * 256 + G in 1/64 px over the scene's floor."""
    rows, columns = cells.shape[:2]
    sheet = cells.transpose(0, 2, 1, 3).reshape(rows * CELL, columns * CELL)
    code = np.round(sheet * ART_HEIGHT / SCENE_HEIGHT * 64).astype(int)
    Image.fromarray(np.dstack([code >> 8, code & 255, code * 0]).astype(np.uint8)).save(path, optimize=True)


if __name__ == '__main__':
    into = Path(sys.argv[1])
    turrets = ('apc', 'light', 'heavy', 'titan', 'rockets')
    # Each picture on a core of its own.
    with ProcessPoolExecutor(6) as cores:
        hull, *tops = cores.map(measure, [into / 'apc_blue.png', *(into / f'turret_{name}_blue.png' for name in turrets)])
    write(hull, into / 'apc_h.png')
    # A turret points anywhere over its hull: at each pixel, over the highest the hull has there whichever way it points.
    under = np.maximum(hull.max(axis=(0, 1)) + OVER, (BEFORE + AT_Y - np.arange(CELL)[:, None]) / ART_HEIGHT)
    for name, turret in zip(turrets, tops):
        write(np.where(turret > 0, np.maximum(turret, under), 0), into / f'turret_{name}_h.png')
