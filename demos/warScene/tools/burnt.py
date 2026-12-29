"""What is left of the tanks: their own pictures with the paint burnt off (apc_burnt.png and turrets_burnt.png, with their .json).

    python3 demos/warScene/tools/burnt.py demos/warScene/img

A tint only multiplies: a blue hull made dark by one is dark blue. So here each pixel keeps how light it was and loses its color, and
goes from soot to scorched steel by it; then blacker and rusty patches over that. The two sides' come out the same, so one is enough.
The first picture of each of the sixteen ways, and its heights as tanks.py left them.

The turrets end painted on the floor, and Decal.stamp goes by the middle of what is drawn in a cell, not of the cell: two pixels nobody
sees put that middle at the point a turret spins about. Needs Pillow and numpy.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

CELL = 144
WAYS = 16
# The middle a turret spins about (wreck.js), in each cell.
SPINS = (70, 57)
TURRETS = ['apc', 'light', 'heavy', 'titan', 'rockets']
SOOT, STEEL, RUST = np.array([17, 16, 15]), np.array([76, 70, 65]), np.array([92, 50, 29])


def patches(rng, px):
    """Smooth spots about `px` wide, 0 to 1."""
    small = Image.fromarray((rng.random((CELL // px + 2,) * 2) * 255).astype(np.uint8))
    return np.asarray(small.resize((CELL, CELL), Image.BICUBIC), np.float32) / 255


def burn(cell, rng):
    """One picture, burnt."""
    rgba = np.asarray(cell, np.float32)
    # Blue or red, the paint is as light as its strongest channel.
    light = rgba[..., :3].max(axis=2, keepdims=True) / 255
    out = SOOT + (STEEL - SOOT) * light ** 1.4
    rust = np.clip((patches(rng, 9) - 0.52) * 4, 0, 1)[..., None] * light
    out = out * (1 - 0.45 * rust) + RUST * light * 0.45 * rust
    out *= 0.45 + 0.75 * np.clip(patches(rng, 14) * 1.3 - 0.1, 0, 1)[..., None]
    # Every pixel a little of its own, as the paint had.
    out *= 0.88 + 0.24 * rng.random((CELL, CELL, 1))
    # The ink stays ink, and the shadow a shadow.
    out = np.where((light < 0.12) | (rgba[..., 3:] < 255), rgba[..., :3], out)
    return Image.fromarray(np.concatenate([out, rgba[..., 3:]], axis=2).clip(0, 255).astype(np.uint8), 'RGBA')


def centre(cell, at):
    """What is drawn in the cell has `at` in its middle."""
    left, top, right, bottom = cell.getbbox()
    wide = max(at[0] - left, right - at[0])
    tall = max(at[1] - top, bottom - at[1])
    corners = (at[0] - wide, at[1] - tall), (at[0] + wide - 1, at[1] + tall - 1)
    for corner in corners:
        assert 0 <= min(corner) and max(corner) < CELL, corner
        if cell.getpixel(corner)[3] == 0:
            cell.putpixel(corner, (0, 0, 0, 1))
    return cell


def first(sheet, row):
    return sheet.crop((0, row * CELL, CELL, (row + 1) * CELL))


def write(folder, name, columns, directions=None, at=None):
    """`columns`: the sheet of each and what its pictures are called; `at`: what each has to have in its middle."""
    out = Image.new('RGBA', (CELL * len(columns), CELL * WAYS))
    frames, animations = {}, {}
    for k, (sheet, called) in enumerate(columns):
        for row in range(WAYS):
            frame = f'{called}_{row:02d}'
            picture = burn(first(sheet, row), np.random.default_rng(100 * k + row))
            out.paste(centre(picture, at) if at else picture, (k * CELL, row * CELL))
            frames[frame] = {
                'frame': {'x': k * CELL, 'y': row * CELL, 'w': CELL, 'h': CELL}, 'sourceSize': {'w': CELL, 'h': CELL},
                'spriteSourceSize': {'x': 0, 'y': 0, 'w': CELL, 'h': CELL},
            }
            animations[frame] = [frame]
    out.save(folder / f'{name}.png', optimize=True)
    data = {'frames': frames, 'animations': animations}
    if directions:
        data['directions'] = directions
    data['meta'] = {'image': f'{name}.png', 'size': {'w': out.width, 'h': out.height}, 'scale': 1}
    (folder / f'{name}.json').write_text(json.dumps(data, separators=(',', ':')) + '\n', newline='\n')


def heights(folder, name, sheets):
    """How high each pixel is, as in the first pictures of the unburnt `sheets`."""
    out = Image.new(Image.open(folder / f'{sheets[0]}_h.png').mode, (CELL * len(sheets), CELL * WAYS))
    for k, sheet in enumerate(sheets):
        out.paste(Image.open(folder / f'{sheet}_h.png').crop((0, 0, CELL, CELL * WAYS)), (k * CELL, 0))
    out.save(folder / f'{name}_h.png', optimize=True)


def main():
    folder = Path(sys.argv[1])
    ways = json.loads((folder / 'apc.json').read_text())['directions']['move']
    # As the hull's, which way each row points.
    turned = lambda called: {way: name.replace('hull', called) for way, name in ways.items()}
    write(folder, 'apc_burnt', [(Image.open(folder / 'apc_blue.png').convert('RGBA'), 'burnt')], {'burnt': turned('burnt')})
    heights(folder, 'apc_burnt', ['apc'])
    write(folder, 'turrets_burnt', [(Image.open(folder / f'turret_{name}_blue.png').convert('RGBA'), name) for name in TURRETS], {name: turned(name) for name in TURRETS}, at=SPINS)
    heights(folder, 'turrets_burnt', [f'turret_{name}' for name in TURRETS])


main()
