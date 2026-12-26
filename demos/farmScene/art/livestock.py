# Draws the farm's animals (python3 livestock.py): the ecosystem's (demos/ecosystemScene/art/fauna.py), of the size they have beside
# a person, in their own colours. They are shapes and not pictures, so a bigger one is as sharp.
import os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
FAUNA = os.path.join(HERE, '../../ecosystemScene/art')
sys.path.insert(0, FAUNA)
import sheet  # noqa: E402

SOURCE = open(os.path.join(FAUNA, 'fauna.py')).read().split("VIEWS = (")[0]


def at(size):
    """fauna.py's names, that draw everything so many times as big."""
    made = SOURCE.replace('W, H = 72, 62', f'S = {size}\nW, H = int(72 * S), int(62 * S)').replace('np.mgrid[0:H, 0:W].astype(float)', 'np.mgrid[0:H, 0:W].astype(float) / S')
    made = made.replace('self.img[int(round(y)), int(round(x))] = (*colour, 255)', 'self.img[int(round(y * S)):int(round(y * S)) + max(1, round(S)), int(round(x * S)):int(round(x * S)) + max(1, round(S))] = (*colour, 255)')
    names = {'__file__': os.path.join(FAUNA, 'fauna.py')}
    exec(made, names)
    return names


def dyed(img, colour):
    """Over its greys, but for its bill, its feet and what is already of a colour."""
    out = img.copy()
    rgb = img[..., :3].astype(int)
    grey = (rgb.max(axis=2) - rgb.min(axis=2) < 14) & (img[..., 3] == 255)
    out[grey, :3] = (rgb[grey] * np.array(colour) / 255).astype(np.uint8)
    return out


frames = {}
SIZES = {'duck': 1.3, 'sheep': 1.55, 'rabbit': 1}
COATS = {'duck': (255, 250, 236), 'sheep': (255, 248, 232), 'rabbit': (206, 170, 130)}
for name, size in SIZES.items():
    fauna = at(size)
    foot = (round(36 * size), round(54 * size))

    def draw(pose, view):
        if name == 'rabbit':
            return fauna['rabbit_side'](pose) if view == 'Side' else fauna['rabbit_front'](pose, view == 'Up')
        return fauna['duck'](pose, view) if name == 'duck' else fauna['beast'](pose, view, **fauna['BEASTS'][name])

    for view in ('Side', 'Down', 'Up'):
        for act, poses in (('Still', ['still']), ('Eat', ['eat', 'still']), ('Go', [0, 1, 2, 3])):
            for k, pose in enumerate(poses):
                frames[f'{name}{act}{view}-{k}'] = (dyed(draw(pose, view), COATS[name]), foot)
print(sheet.save(frames, os.path.join(HERE, '../img'), 'livestock', 512))
