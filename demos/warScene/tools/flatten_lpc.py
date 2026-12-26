"""Flattens the characters of an army: each frame of a .lpc is some ten pieces (head, chest, legs, gun...), each a quad to
draw. With forty thousand people in view that is what the renderer spends its time on, so here every frame an action uses
becomes one picture. The loose parts the gore throws (`parts`) stay as they are, and actions nobody plays are left out.
The workers get their tools here: a pickaxe, an axe and a scythe, in the hand as they walk and as they work; and the mechanics
and the engineers their hammer.

    python3 demos/warScene/tools/flatten_lpc.py <folder of .lpc files> demos/warScene/lpc <the generator's spritesheets>

Needs Pillow and numpy. The files and the tools come from the character generator (github.com/brotochola/characters.lpc);
keep the originals: a flat one cannot be unflattened.
"""
import io
import json
import math
import sys
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

DEATHS = ['fall_backward', 'blast_launch', 'blast_fly', 'blast_land', 'die_shot_gut', 'die_shot_knockback', 'die_shot_spin']
GUNS = {'rifle': 'm16', 'gunner': 'ak47', 'rocket': 'bazooka', 'flamer': 'shotgun'}
# What each kind plays (soldier.js, POSES); every file keeps `walk`, which says where the loose parts rest.
PLAYS = {kind: [f'{gun}_{a}' for a in ('walk', 'run', 'aim', 'shoot')] for kind, gun in GUNS.items()}
PLAYS['grenadier'] = ['idle', 'run', 'throw']
PLAYS['workman'] = PLAYS['workwoman'] = ['idle', 'bag_walk']
PLAYS['medic'] = ['idle', 'run', 'spellcast']
PLAYS['mechanic'] = PLAYS['engineer'] = ['idle', 'run']
ROOM = 64  # px round the 64 px cell, for what sticks out
SIDES = ['up', 'left', 'down', 'right']  # the rows of a sheet
# A tool's actions: [the action it is held in, the sheets behind and before the body, their cell, the steps: (frame, ms)].
# `{body}`: the hands of a man's sheets are not where a woman's are. A blow is LPC's slash backwards: up, and down hard.
BLOW = [(5, 150), (4, 110), (3, 60), (1, 60), (0, 330)]
SWING = [(0, 210), (1, 90), (2, 80), (3, 80), (4, 80), (5, 260)]
WORKERS = {
    'dig': ('slash', 'tools/pickaxe/bg.png', 'tools/pickaxe/fg.png', 128, BLOW),
    'dig_walk': ('walk', None, 'tools/pickaxe/{body}/walk.png', 64, None),
    'chop': ('slash', 'tools/axe/bg.png', 'tools/axe/fg.png', 128, BLOW),
    'chop_walk': ('walk', None, 'tools/axe/{body}/walk.png', 64, None),
    'reap': ('slash', 'weapon/polearm/scythe/attack_slash/behind/scythe.png', 'weapon/polearm/scythe/attack_slash/scythe.png', 192, SWING),
    'reap_walk': ('walk', 'weapon/polearm/scythe/universal_behind/walk/scythe.png', 'weapon/polearm/scythe/walk/scythe.png', 64, None),
}
MENDERS = {'mend': ('slash', 'tools/hammer/bg.png', 'tools/hammer/fg.png', 128, [(5, 170), (4, 120), (3, 60), (1, 60), (0, 340)])}
TOOLS = {'workman': WORKERS, 'workwoman': WORKERS, 'mechanic': MENDERS, 'engineer': MENDERS}
HANDS = (['bluecarrot16', 'JaidynReiman', 'Pierre Vigier (pvigier)', 'Tuomo Untinen (reemax)'],
         ['OGA-BY 3.0', 'CC-BY 4.0', 'CC-BY-SA 3.0', 'GPL 2.0'], ['https://opengameart.org/content/lpc-hand-tools'])
WORKERS_CREDITS = [
    ('tools/pickaxe, tools/axe', 'LPC hand tools, held by the workers', *HANDS),
    ('weapon/polearm/scythe', 'LPC scythe, held by the workers', ['bluecarrot16'], ['CC-BY-SA 3.0'], ['https://opengameart.org/content/lpc-extended-weapon-animations']),
]
MENDERS_CREDITS = [('tools/hammer', 'LPC hammer, held by the mechanics and the engineers', *HANDS)]
CREDITS = {'workman': WORKERS_CREDITS, 'workwoman': WORKERS_CREDITS, 'mechanic': MENDERS_CREDITS, 'engineer': MENDERS_CREDITS}
WIDE = 1024


def draw(frame, pieces, atlas, behind=None, before=None):
    """The frame's picture, its layers one over another, and where its corner is: (rgba, x, y). `behind`, `before`: a tool's."""
    side = 64 + 2 * ROOM
    out = np.zeros((side, side, 4), np.float64)  # premultiplied
    ys, xs = np.mgrid[0:side, 0:side]
    xs = xs + 0.5 - ROOM
    ys = ys + 0.5 - ROOM

    def lay(cell):
        if cell is None:
            return
        at = ROOM + 32 - cell.shape[0] // 2
        a = cell[:, :, 3:4] / 255
        part = out[at:at + cell.shape[0], at:at + cell.shape[1]]
        part[:] = np.concatenate([cell[:, :, :3] / 255 * a, a], axis=2) + part * (1 - a)

    lay(behind)
    for layer in frame['layers']:
        piece = pieces.get(layer['p'])
        if piece is None:
            continue
        rx, ry, w, h = piece['rect']
        r = math.radians(layer.get('r', 0))
        c, s = math.cos(r), math.sin(r)
        dx = xs - (piece['at'][0] + layer.get('x', 0) + piece['pivot'][0])
        dy = ys - (piece['at'][1] + layer.get('y', 0) + piece['pivot'][1])
        u = np.floor((dx * c + dy * s) / layer.get('sx', 1) + piece['pivot'][0] + 1e-6).astype(int)
        v = np.floor((-dx * s + dy * c) / layer.get('sy', 1) + piece['pivot'][1] + 1e-6).astype(int)
        inside = (u >= 0) & (v >= 0) & (u < w) & (v < h)
        texel = atlas[ry + v[inside], rx + u[inside]].astype(np.float64) / 255
        a = texel[:, 3:4] * layer.get('a', 1)
        over = np.concatenate([texel[:, :3] * a, a], axis=1)
        out[inside] = over + out[inside] * (1 - a)
    lay(before)
    alpha = out[:, :, 3]
    rows = np.flatnonzero(alpha.max(axis=1) > 0.002)
    columns = np.flatnonzero(alpha.max(axis=0) > 0.002)
    if len(rows) == 0:
        return np.zeros((1, 1, 4), np.uint8), 32, 32
    y0, y1, x0, x1 = rows[0], rows[-1] + 1, columns[0], columns[-1] + 1
    assert y0 > 0 and x0 > 0 and y1 < side and x1 < side, 'a frame sticks out of its room'
    cut = out[y0:y1, x0:x1]
    rgb = np.divide(cut[:, :, :3], cut[:, :, 3:4], out=np.zeros_like(cut[:, :, :3]), where=cut[:, :, 3:4] > 0)
    return (np.concatenate([rgb, cut[:, :, 3:4]], axis=2) * 255 + 0.5).astype(np.uint8), int(x0 - ROOM), int(y0 - ROOM)


def pack(pictures):
    """Shelves, the tallest first: (atlas, [(x, y)])."""
    order = sorted(range(len(pictures)), key=lambda k: -pictures[k].shape[0])
    places = [None] * len(pictures)
    x = y = shelf = 0
    for k in order:
        h, w = pictures[k].shape[:2]
        if x + w > WIDE:
            x, y, shelf = 0, y + shelf + 1, 0
        places[k] = (x, y)
        x += w + 1
        shelf = max(shelf, h)
    atlas = np.zeros((y + shelf, WIDE, 4), np.uint8)
    for (px, py), picture in zip(places, pictures):
        atlas[py:py + picture.shape[0], px:px + picture.shape[1]] = picture
    return atlas, places


def cell_of(sheets, name, body, size, side, column):
    """One cell of a tool's sheet, or None."""
    if name is None:
        return None
    path = sheets / name.format(body=body)
    if path not in cell_of.read:
        cell_of.read[path] = np.array(Image.open(path).convert('RGBA'))
    row = SIDES.index(side) * size
    return cell_of.read[path][row:row + size, column * size:(column + 1) * size]


cell_of.read = {}


def flatten(source, target, sheets):
    files = zipfile.ZipFile(source)
    doc = json.loads(files.read('character-extended.json'))
    image = doc['meta']['image']
    atlas = np.array(Image.open(io.BytesIO(files.read(image))).convert('RGBA'))
    keeps = [*PLAYS[source.stem.split('-')[1]], *DEATHS, 'walk']
    actions = {name: doc['actions'][name] for name in dict.fromkeys(keeps)}
    wanted = dict.fromkeys(step['f'] for action in actions.values() for steps in action['directions'].values() for step in steps)

    pictures, index, pieces, frames = [], {}, {}, {}

    def keep(name, picture, at, pivot):
        key = (picture.shape, picture.tobytes())
        if key not in index:
            index[key] = len(pictures)
            pictures.append(picture)
        pieces[name] = {'rect': index[key], 'at': at, 'pivot': pivot}

    before = 0
    kind = source.stem.split('-')[1]
    for action, (held, behind, over, size, steps) in TOOLS.get(kind, {}).items():
        base = doc['actions'][held]
        body = 'thin' if kind == 'workwoman' else 'male'
        directions = {}
        for side in SIDES:
            directions[side] = []
            for column, ms in steps or [(int(step['f'].rsplit('_', 1)[1]), step['t']) for step in base['directions'][side]]:
                name = f'{action}_{side}_{column}'
                frame = doc['frames'][f'{held}_{side}_{column}']
                cells = [cell_of(sheets, sheet, body, size, side, column) for sheet in (behind, over)]
                picture, x, y = draw(frame, doc['pieces'], atlas, *cells)
                keep(name, picture, [x, y], [32 - x, 32 - y])
                frames[name] = {**frame, 'layers': [{'p': name}]}
                directions[side].append({'f': name, 't': ms})
        actions[action] = {**base, 'label': action, 'directions': directions}
    for name in wanted:
        frame = doc['frames'][name]
        before += len(frame['layers'])
        picture, x, y = draw(frame, doc['pieces'], atlas)
        keep(name, picture, [x, y], [32 - x, 32 - y])
        frames[name] = {**frame, 'layers': [{'p': name}]}
    loose = {p for blown in doc['parts'].values() for parts in blown.values() for names in parts.values() for p in names}
    for name in loose:
        piece = doc['pieces'][name]
        x, y, w, h = piece['rect']
        keep(name, atlas[y:y + h, x:x + w], piece['at'], piece['pivot'])
    packed, places = pack(pictures)
    for piece in pieces.values():
        k = piece['rect']
        piece['rect'] = [*places[k], pictures[k].shape[1], pictures[k].shape[0]]
    doc.update(pieces=pieces, frames=frames, actions=actions)
    doc['meta']['size'] = {'w': packed.shape[1], 'h': packed.shape[0]}
    doc['meta'].pop('maps', None)

    more = CREDITS.get(kind, [])
    doc['credits'] += [dict(zip(('file', 'notes', 'authors', 'licenses', 'urls'), credit)) for credit in more]

    png = io.BytesIO()
    Image.fromarray(packed).save(png, 'PNG')
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as out:
        for name in files.namelist():
            if name.endswith(('-normal.png', '-height.png')):
                continue
            data = files.read(name)
            if name == image:
                data = png.getvalue()
            elif name == 'character-extended.json':
                data = json.dumps(doc, separators=(',', ':')).encode()
            elif name == 'credits.txt':
                for file, notes, authors, licenses, urls in more:
                    lists = ''.join(f'\t- {title}:\n' + ''.join(f'\t\t- {one}\n' for one in some) for title, some in (('Licenses', licenses), ('Authors', authors), ('Links', urls)))
                    data = data.rstrip() + f'\n\n{file}\n\t- Note: {notes}\n{lists}'.encode()
            elif name == 'credits.csv':
                for file, notes, *some in more:
                    data = data.rstrip() + ('\n' + ','.join(f'"{one}"' for one in (file, notes, *map(', '.join, (some[0], some[1], some[2])))) + '\n').encode()
            out.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED, 9)
    print(f'{source.name}: {len(frames)} frames, {before / max(1, len(wanted)):.1f} pieces a frame before, {packed.shape[1]}x{packed.shape[0]}, {target.stat().st_size // 1024} KB')


if __name__ == '__main__':
    folder, into, tools = map(Path, sys.argv[1:4])
    for path in sorted(folder.glob('*.lpc')):
        flatten(path, into / path.name, tools)
