"""Flattens the characters of an army: each frame of a .lpc is some ten pieces (head, chest, legs, gun...), each a quad to
draw. With forty thousand people in view that is what the renderer spends its time on, so here every frame an action uses
becomes one picture. The loose parts the gore throws (`parts`) stay as they are, and actions nobody plays are left out.

    python3 demos/warScene/tools/flatten_lpc.py <folder of .lpc files> demos/warScene/lpc

Needs Pillow and numpy. The files come from the character generator (github.com/brotochola/characters.lpc); keep the
originals: a flat one cannot be unflattened.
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
PLAYS['workman'] = PLAYS['workwoman'] = ['idle', 'slash', 'bag_walk', 'thrust']
ROOM = 48  # px round the 64 px cell, for what sticks out
WIDE = 1024


def draw(frame, pieces, atlas):
    """The frame's picture, its layers one over another, and where its corner is: (rgba, x, y)."""
    side = 64 + 2 * ROOM
    out = np.zeros((side, side, 4), np.float64)  # premultiplied
    ys, xs = np.mgrid[0:side, 0:side]
    xs = xs + 0.5 - ROOM
    ys = ys + 0.5 - ROOM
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


def flatten(source, target):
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
            out.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED, 9)
    print(f'{source.name}: {len(frames)} frames, {before / len(frames):.1f} pieces a frame before, {packed.shape[1]}x{packed.shape[0]}, {target.stat().st_size // 1024} KB')


if __name__ == '__main__':
    folder, into = map(Path, sys.argv[1:3])
    for path in sorted(folder.glob('*.lpc')):
        flatten(path, into / path.name)
