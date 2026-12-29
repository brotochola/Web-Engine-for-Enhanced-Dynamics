"""Tongues of flame and balls of fire as somebody would draw them, for fires made of particles (flames.png and .json, flames.js).

    python3 demos/warScene/tools/flames.py demos/warScene/img

Each row is one tongue, and its eight pictures are its life: a drop, that stretches, curls at the tip, leaves the ground, breaks and is
a curl in the air. They are white, a little redder up at the tip, and their edge is a little soft: the game gives them their color, and where
two of one color overlap they are nearly one flame. The rows below are the balls of a blast: small and round, then with curls all round, then
hollow, from the inside out, till they are some curls too. A particle is drawn by the middle of what is in a cell, so two pixels nobody sees, in opposite corners, keep that middle still.
Needs Pillow and numpy.
"""
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

WIDE, TALL = 64, 96
LIFE = 8
# Drawn so many times larger, and brought down: an edge with no steps. And how soft it is, px.
FINE = 6
SOFT = 0.9
# What the tip keeps of the color it is given.
TIP = (245, 176, 120)
# Where its foot is across the cell, how it leans, how it waves, how much its tip curls and which way, how fat it is; and a second, smaller tip: from where, and its lean.
TONGUES = [
    dict(foot=0.74, lean=-0.30, wave=0.75, curl=7.5, fat=0.20, side=(0.34, -1.0)),
    dict(foot=0.34, lean=0.34, wave=-0.80, curl=-8.5, fat=0.17, side=None),
    dict(foot=0.30, lean=-0.12, wave=-0.95, curl=8.0, fat=0.18, side=(0.28, 0.9)),
    dict(foot=0.44, lean=0.20, wave=0.90, curl=-6.5, fat=0.22, side=(0.42, 1.1)),
    dict(foot=0.58, lean=-0.38, wave=-0.55, curl=10.0, fat=0.15, side=None),
]
STEPS = 90


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def tongue(draw, x, y, angle, long, fat, shape, age, foot):
    """Circles one after another along a line that waves and curls, wide at the foot and ending in a point. From `foot` of it up: it leaves the ground."""
    step = long / STEPS
    places = []
    for k in range(STEPS + 1):
        t = k / STEPS
        places.append((t, x, y, angle))
        turn = shape['wave'] * math.cos(t * 5.2 + age * 3.4) * 1.6 + shape['curl'] * smooth(0.5, 0.95, t) * (0.3 + 0.9 * age)
        angle += turn / STEPS
        x += math.sin(angle) * step
        y -= math.cos(angle) * step
    for t, px, py, _ in places:
        if t < foot:
            continue
        # From where it starts now, a leaf: narrow below, a point above.
        s = (t - foot) / (1 - foot)
        r = fat * (0.2 + 0.8 * smooth(0, 0.36, s)) * ((1 - s) ** 0.62) * (1 - 0.3 * s) * 1.12
        # It breaks in two as it goes.
        gap = smooth(0.55, 0.85, age) * math.exp(-(((s - 0.30) / 0.11) ** 2)) * 1.4
        r *= max(0, 1 - gap)
        # What is under the break goes out first, and the curl is left alone.
        if s < 0.3:
            r *= 1 - smooth(0.62, 1, age)
        if r > 0.35 * FINE:
            draw.ellipse((px - r, py - r, px + r, py + r), fill=255)
    return places


def picture(shape, frame):
    w, h = WIDE * FINE, TALL * FINE
    mask = Image.new('L', (w, h), 0)
    draw = ImageDraw.Draw(mask)
    age = frame / (LIFE - 1)
    long = h * (0.20 + 0.60 * smooth(0, 0.45, age))
    foot = 0.6 * smooth(0.4, 1, age)
    fat = w * shape['fat'] * (0.5 + 0.55 * smooth(0, 0.42, age) - 0.45 * smooth(0.42, 1, age))
    places = tongue(draw, w * shape['foot'], h * 0.85, shape['lean'], long, fat, shape, age, foot)
    if shape['side'] and age < 0.8:
        at, lean = shape['side']
        t, x, y, angle = places[int(at * STEPS)]
        small = dict(shape, wave=-shape['wave'], curl=math.copysign(3, lean))
        tongue(draw, x, y, angle + lean, long * 0.42 * smooth(0.05, 0.5, age), fat * 0.55, small, age, max(0, (age - 0.5) * 1.6))
    alpha = mask.filter(ImageFilter.GaussianBlur(SOFT * FINE)).resize((WIDE, TALL), Image.LANCZOS)
    alpha.putpixel((0, 0), max(1, alpha.getpixel((0, 0))))
    alpha.putpixel((WIDE - 1, TALL - 1), max(1, alpha.getpixel((WIDE - 1, TALL - 1))))
    out = Image.new('RGBA', (WIDE, TALL))
    for row in range(TALL):
        up = smooth(0.15, 0.95, 1 - row / (TALL * 0.88)) if row < TALL * 0.88 else 0
        out.paste(tuple(round(255 + (tip - 255) * up) for tip in TIP), (0, row, WIDE, row + 1))
    out.putalpha(alpha)
    return out



# A blast's: how many curls it has round it, which way they turn, and where it opens first.
BALLS = [
    dict(curls=9, turns=3.2, start=0.2, opens=(0.10, 0.16)),
    dict(curls=7, turns=-3.6, start=0.7, opens=(-0.16, 0.08)),
    dict(curls=8, turns=3.0, start=0.0, opens=(0.05, -0.14)),
]
BALL = 96


def ball(shape, frame):
    size = BALL * FINE
    mask = Image.new('L', (size, size), 0)
    draw = ImageDraw.Draw(mask)
    age = frame / (LIFE - 1)
    middle = size / 2
    across = size * (0.13 + 0.17 * smooth(0, 0.35, age) + 0.02 * age)
    curls = shape['curls']
    long = size * 0.24 * smooth(0, 0.4, age)
    for k in range(curls):
        angle = (k + shape['start']) / curls * 2 * math.pi
        # No two alike.
        own = 0.6 + 0.6 * ((k * 0.618 + shape['start']) % 1)
        x, y = middle + math.sin(angle) * across * 0.72, middle - math.cos(angle) * across * 0.72
        r = across * 0.5 * own
        draw.ellipse((x - r, y - r, x + r, y + r), fill=255)
        # Every other lump has a curl: it is a cloud, not a star.
        if k % 2 == 0 and long > size * 0.05:
            curl = dict(wave=0.2, curl=shape['turns'] * 2.4)
            tongue(draw, x, y, angle - 0.2 * shape['turns'], long * (0.7 + 0.5 * own), across * 0.44 * own, curl, 0.75, 0)
    r = across * 0.8
    draw.ellipse((middle - r, middle - r, middle + r, middle + r), fill=255)
    open_ = smooth(0.38, 1, age)
    if open_ > 0:
        # Hollow: some circles that grow from about the middle and leave the rim in pieces.
        for k in range(5):
            angle = k * 2.51 + shape['start'] * 5
            away = across * 0.62 * open_ * (0 if k == 0 else 1)
            x = middle + shape['opens'][0] * size * 0.6 + math.cos(angle) * away
            y = middle + shape['opens'][1] * size * 0.6 + math.sin(angle) * away
            r = across * (0.98 if k == 0 else 0.66 + 0.1 * (k % 3)) * open_
            draw.ellipse((x - r, y - r, x + r, y + r), fill=0)
    alpha = mask.filter(ImageFilter.GaussianBlur(SOFT * FINE)).resize((BALL, BALL), Image.LANCZOS)
    for at in ((0, 0), (BALL - 1, BALL - 1)):
        alpha.putpixel(at, max(1, alpha.getpixel(at)))
    out = Image.new('RGBA', (BALL, BALL))
    for y in range(BALL):
        for x in range(BALL):
            far = smooth(0.2, 1, math.hypot(x - BALL / 2, y - BALL / 2) / (BALL * 0.46))
            out.putpixel((x, y), tuple(round(255 + (tip - 255) * far) for tip in TIP) + (255,))
    out.putalpha(alpha)
    return out


def main():
    folder = Path(sys.argv[1])
    sheet = Image.new('RGBA', (BALL * LIFE, TALL * len(TONGUES) + BALL * len(BALLS)), (255, 255, 255, 0))
    frames, animations = {}, {}
    rows = [('flame', k, picture, shape, WIDE, TALL, k * TALL) for k, shape in enumerate(TONGUES)]
    rows += [('ball', k, ball, shape, BALL, BALL, len(TONGUES) * TALL + k * BALL) for k, shape in enumerate(BALLS)]
    for kind, row, drawn, shape, wide, tall, top in rows:
        names = []
        for k in range(LIFE):
            sheet.paste(drawn(shape, k), (k * wide, top))
            name = f'{kind}_{row}_{k}'
            frames[name] = {
                'frame': {'x': k * wide, 'y': top, 'w': wide, 'h': tall}, 'sourceSize': {'w': wide, 'h': tall},
                'spriteSourceSize': {'x': 0, 'y': 0, 'w': wide, 'h': tall},
            }
            names.append(name)
        animations[f'{kind}_{row}'] = names
    sheet.save(folder / 'flames.png', optimize=True)
    data = {'frames': frames, 'animations': animations, 'meta': {'image': 'flames.png', 'size': {'w': sheet.width, 'h': sheet.height}, 'scale': 1}}
    (folder / 'flames.json').write_text(json.dumps(data, separators=(',', ':')) + '\n', newline='\n')


main()
