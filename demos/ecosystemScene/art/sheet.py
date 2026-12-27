# Packs pictures in a sheet: each cut to what is drawn of it, in a frame where its foot is always at the same share of the
# frame (0.5, 0.9), so that one anchor does for all of them.
import json, os
import cv2
import numpy as np

ANCHOR = (0.5, 0.9)


def save(frames, folder, name, wide):
    """`frames`: name to (rgba, (foot x, foot y)), and a third, the share of its height where the foot is, if not ANCHOR's. Names that end in a dash and a number (hop-0, hop-1) are one animation."""
    cut = {}
    for key, (img, (fx, fy), *at) in frames.items():
        ay = at[0] if at else ANCHOR[1]
        ys, xs = np.nonzero(img[..., 3])
        x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        # The smallest frame that holds it with its foot at the anchor. Of a multiple of 10, for a whole anchor.
        half = max(fx - x0, x1 - fx)
        tall = max((fy - y0) / ay, (y1 - fy) / (1 - ay))
        w = 2 * int(np.ceil(half))
        h = 10 * int(np.ceil(tall / 10))
        cut[key] = (img[y0:y1, x0:x1], int(w / 2 - (fx - x0)), int(round(h * ay - (fy - y0))), w, h)
    x = y = row = 0
    places = {}
    for key in sorted(cut, key=lambda k: -cut[k][0].shape[0]):
        h, w = cut[key][0].shape[:2]
        if x + w > wide:
            x, y, row = 0, y + row + 1, 0
        places[key] = (x, y)
        x += w + 1
        row = max(row, h)
    out = np.zeros((y + row, wide, 4), np.uint8)
    data = {'frames': {}, 'animations': {}, 'meta': {'image': f'{name}.png', 'size': {'w': wide, 'h': int(y + row)}, 'scale': 1}}
    for key in frames:
        img, ox, oy, w, h = cut[key]
        px, py = places[key]
        ih, iw = img.shape[:2]
        out[py:py + ih, px:px + iw] = img
        data['frames'][key] = {
            'frame': {'x': px, 'y': py, 'w': iw, 'h': ih}, 'rotated': False, 'trimmed': True,
            'spriteSourceSize': {'x': ox, 'y': oy, 'w': iw, 'h': ih}, 'sourceSize': {'w': w, 'h': h},
        }
        data['animations'].setdefault(key.split('-')[0], []).append(key)
    cv2.imwrite(os.path.join(folder, f'{name}.png'), out[..., [2, 1, 0, 3]])
    json.dump(data, open(os.path.join(folder, f'{name}.json'), 'w'), separators=(',', ':'))
    return out.shape, len(frames)
