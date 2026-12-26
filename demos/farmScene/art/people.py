# Dresses the people of the valley, out of the sheets of the character generator (github.com/brotochola/characters.lpc), and
# puts their tools in their hands. Each frame is one picture.
#
#   python3 demos/farmScene/art/people.py <the generator's folder>
#
# Needs numpy, opencv and Pillow. Who drew each layer: ../CREDITS.md.
import os, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import sheet  # noqa: E402

SHEETS = os.path.join(sys.argv[1], 'spritesheets')
SIDES = ['up', 'left', 'down', 'right']  # the rows of a sheet
CELL = 192  # room for the scythe
STEPS = {'idle': 2, 'walk': 9, 'run': 8, 'thrust': 8, 'slash': 6}

SKIN = [(66, 28, 30), (154, 76, 56), (208, 131, 88), (236, 178, 129), (252, 220, 184)]
TAN = [(46, 22, 24), (112, 58, 40), (160, 98, 62), (196, 136, 92), (226, 176, 130)]
DARK = [(28, 14, 16), (66, 38, 30), (98, 60, 44), (128, 84, 62), (160, 112, 84)]
STRAW = [(104, 70, 30), (186, 140, 62), (226, 186, 100), (244, 216, 138), (252, 238, 182)]
DENIM = [(24, 32, 58), (42, 60, 98), (62, 88, 134), (90, 120, 166), (128, 156, 194)]
BROWN = [(36, 22, 18), (72, 46, 32), (106, 70, 46), (140, 98, 64), (176, 132, 92)]
RED = [(70, 18, 26), (132, 34, 38), (180, 56, 48), (212, 90, 66), (236, 138, 102)]
GREEN = [(22, 46, 36), (40, 82, 54), (66, 118, 70), (102, 152, 88), (150, 188, 118)]
CREAM = [(104, 84, 70), (168, 146, 122), (212, 194, 164), (236, 224, 198), (250, 244, 228)]
MUSTARD = [(88, 52, 20), (150, 98, 30), (200, 144, 46), (228, 180, 76), (246, 214, 126)]
PLUM = [(48, 24, 48), (88, 46, 80), (128, 74, 112), (164, 108, 142), (200, 150, 176)]
GREY = [(52, 48, 56), (104, 100, 108), (152, 150, 154), (192, 192, 192), (228, 228, 224)]
HAIR = [(38, 20, 18), (78, 44, 28), (118, 70, 40), (156, 100, 58), (194, 140, 88)]
GINGER = [(78, 30, 16), (140, 58, 24), (188, 90, 36), (222, 128, 58), (244, 172, 98)]
BLACK = [(18, 16, 24), (36, 32, 44), (58, 52, 66), (84, 78, 92), (120, 114, 126)]

# Each layer: its folder and its colours; the lowest first.
PEOPLE = {
    'joe': [
        ('body/bodies/male', SKIN), ('feet/boots/basic/male', BROWN), ('legs/pants/male', DENIM), ('torso/clothes/shortsleeve/tshirt/male', RED),
        ('torso/aprons/overalls/male', DENIM), ('head/heads/human/male', SKIN), ('hair/plain/adult', HAIR), ('hat/pirate/bonnie/adult', STRAW),
    ],
    'ana': [
        ('hair/braid/adult/bg', GINGER), ('body/bodies/female', SKIN), ('feet/boots/basic/thin', BROWN), ('legs/pants/thin', DENIM),
        ('torso/clothes/shortsleeve/tshirt/female', MUSTARD), ('torso/aprons/overalls/female', DENIM), ('head/heads/human/female', SKIN),
        ('hair/braid/adult/fg', GINGER), ('hat/pirate/bonnie/adult', STRAW),
    ],
    'mara': [
        ('body/bodies/female', TAN), ('feet/boots/basic/thin', BROWN), ('legs/skirts/plain/thin', PLUM), ('torso/clothes/longsleeve/longsleeve2/female', CREAM),
        ('head/heads/human/female', TAN), ('hair/bob/adult', BLACK), ('hat/pirate/kerchief/adult', RED),
    ],
    'otto': [
        ('body/bodies/male', SKIN), ('feet/boots/basic/male', BLACK), ('legs/pants/male', BROWN), ('torso/clothes/longsleeve/longsleeve2/male', GREEN),
        ('torso/aprons/suspenders/male', BROWN), ('head/heads/human/male_plump', SKIN), ('beards/beard/basic', GREY), ('hat/formal/bowler/adult', BLACK),
    ],
    'nina': [
        ('hair/long_tied/adult/bg', BLACK), ('body/bodies/female', DARK), ('feet/boots/basic/thin', BROWN), ('legs/pants/thin', GREEN),
        ('torso/clothes/shortsleeve/tshirt/female', CREAM), ('head/heads/human/female', DARK), ('hair/long_tied/adult', BLACK), ('hair/long_tied/adult/fg', BLACK),
    ],
}
PLAYS = {
    'joe': ['idle', 'walk', 'hoe', 'water', 'chop', 'reap'], 'ana': ['idle', 'walk', 'hoe', 'water', 'chop', 'reap'],
    'mara': ['idle'], 'otto': ['idle', 'walk'], 'nina': ['idle', 'walk'],
}
# What is done with a tool: [the body's sheet, the tool's behind and before, their cell, the columns in order].
TOOLS = {
    'hoe': ('thrust', 'tools/hoe/bg/thrust.png', 'tools/hoe/fg/thrust.png', 64, [0, 1, 2, 3, 4, 5, 6, 7]),
    'water': ('thrust', 'tools/watering_can/bg/thrust.png', 'tools/watering_can/fg/thrust.png', 64, [0, 1, 2, 3, 4, 5]),
    'chop': ('slash', 'tools/axe/bg.png', 'tools/axe/fg.png', 128, [5, 4, 3, 1, 0]),
    'reap': ('slash', 'weapon/polearm/scythe/attack_slash/behind/scythe.png', 'weapon/polearm/scythe/attack_slash/scythe.png', 192, [0, 1, 2, 3, 4, 5]),
}

_read = {}


def read(path):
    if path not in _read:
        full = os.path.join(SHEETS, path)
        _read[path] = np.array(Image.open(full).convert('RGBA')) if os.path.exists(full) else None
    return _read[path]


def dye(cell, ramp):
    """The layer in other colours, by how light each of its own is."""
    out = cell.copy()
    seen = cell[..., 3] > 0
    if not seen.any():
        return out
    light = cell[..., :3] @ np.array([0.3, 0.59, 0.11])
    ramp = np.array(ramp, float)
    at = np.interp(light[seen], [20, 70, 125, 180, 235], range(5))
    out[seen, :3] = np.stack([np.interp(at, range(5), ramp[:, c]) for c in range(3)], axis=1)
    return out


def skin(cell, ramp):
    """A head or a body: what is flesh in it is dyed, and its eyes are left."""
    r, g, b = (cell[..., c].astype(int) for c in range(3))
    flesh = (r > g) & (g >= b - 4) & (r - b > 22)
    out = cell.copy()
    dyed = dye(cell, ramp)
    out[flesh] = dyed[flesh]
    return out


def lay(out, cell):
    if cell is None:
        return
    n = cell.shape[0]
    at = (CELL - n) // 2
    part = out[at:at + n, at:at + n]
    a = cell[..., 3:4] / 255
    part[:] = np.concatenate([cell[..., :3] * a + part[..., :3] * (1 - a), np.maximum(cell[..., 3:4], part[..., 3:4])], axis=2)


def cut(path, side, column, size=64):
    image = read(path)
    if image is None:
        return None
    row = SIDES.index(side) * size
    column = min(column, image.shape[1] // size - 1)
    return image[row:row + size, column * size:(column + 1) * size]


def layer_of(folder, action):
    """Some layers have a sheet an action, and some have none for one of them."""
    for path in (f'{folder}/{action}.png', f'{folder}/walk.png'):
        if read(path) is not None:
            return path, path.endswith(f'{action}.png')
    return None, False


def frame(layers, action, side, column, behind=None, before=None):
    out = np.zeros((CELL, CELL, 4), np.float64)
    # Its shadow, as the plants have theirs.
    yy, xx = np.mgrid[0:CELL, 0:CELL]
    shade = ((xx - 95.5) / 13) ** 2 + ((yy - (64 + 61)) / 4.6) ** 2 < 1
    out[shade] = (20, 26, 18, 90)
    lay(out, behind)
    for folder, ramp in layers:
        path, own = layer_of(folder, action)
        if path is None:
            continue
        cell = cut(path, side, column if own else 0)
        lay(out, (skin if folder.startswith(('body', 'head')) else dye)(cell, ramp))
    lay(out, before)
    return np.clip(out + 0.5, 0, 255).astype(np.uint8)


frames = {}
for who, layers in PEOPLE.items():
    for action in PLAYS[who]:
        for side in SIDES:
            if action in TOOLS:
                held, behind, before, size, columns = TOOLS[action]
                for k, column in enumerate(columns):
                    img = frame(layers, held, side, column, cut(behind, side, column, size), cut(before, side, column, size))
                    frames[f'{who}_{action}_{side}-{k}'] = (img, (96, 64 + 62))
            else:
                for k in range(STEPS[action]):
                    frames[f'{who}_{action}_{side}-{k}'] = (frame(layers, action, side, k), (96, 64 + 62))

print(sheet.save(frames, os.path.join(HERE, '../img'), 'people', 1024))
