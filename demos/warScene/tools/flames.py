"""Tongues of flame as somebody would draw them, for fires made of particles (flames.png and .json, flames.js).

    python3 demos/warScene/tools/flames.py demos/warScene/img

Each row is one tongue, and its eight pictures are its life: a drop, that stretches, curls at the tip, leaves the ground, breaks and is
a curl in the air. They are white, a little redder up at the tip, and their edge is a little soft: the game gives them their color, and where
two of one color overlap they are nearly one flame. A particle is drawn by the middle of what is in a cell, so two pixels nobody sees, in opposite corners, keep that middle still.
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


def main():
    folder = Path(sys.argv[1])
    sheet = Image.new('RGBA', (WIDE * LIFE, TALL * len(TONGUES)), (255, 255, 255, 0))
    frames, animations = {}, {}
    for row, shape in enumerate(TONGUES):
        names = []
        for k in range(LIFE):
            sheet.paste(picture(shape, k), (k * WIDE, row * TALL))
            name = f'flame_{row}_{k}'
            frames[name] = {
                'frame': {'x': k * WIDE, 'y': row * TALL, 'w': WIDE, 'h': TALL}, 'sourceSize': {'w': WIDE, 'h': TALL},
                'spriteSourceSize': {'x': 0, 'y': 0, 'w': WIDE, 'h': TALL},
            }
            names.append(name)
        animations[f'flame_{row}'] = names
    sheet.save(folder / 'flames.png', optimize=True)
    data = {'frames': frames, 'animations': animations, 'meta': {'image': 'flames.png', 'size': {'w': sheet.width, 'h': sheet.height}, 'scale': 1}}
    (folder / 'flames.json').write_text(json.dumps(data, separators=(',', ':')) + '\n', newline='\n')


main()
