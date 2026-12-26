# Makes the sounds of the farm (python3 sounds.py, with numpy and ffmpeg). hoe, chop and reap are Red Harvest's.
import os, subprocess
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '../sounds')
RATE = 44100
rng = np.random.default_rng(3)


def t(s):
    return np.arange(int(s * RATE)) / RATE


def noise(s):
    return rng.uniform(-1, 1, int(s * RATE))


def low(x, hz):
    """One pole, twice."""
    a = 1 - np.exp(-2 * np.pi * np.broadcast_to(hz, x.shape) / RATE)
    out = x
    for _ in range(2):
        y = np.empty_like(out)
        v = 0.0
        for k in range(len(out)):
            v += a[k] * (out[k] - v)
            y[k] = v
        out = y
    return out


def band(x, lo, hi):
    return low(x, hi) - low(x, lo)


def fade(x, attack, tail):
    s = np.arange(len(x)) / RATE
    return x * np.clip(s / attack, 0, 1) * np.exp(-s / tail)


def add(*parts):
    n = max(at + len(x) for at, x in parts)
    out = np.zeros(n)
    for at, x in parts:
        out[at:at + len(x)] += x
    return out


def note(hz, s, tail, bright=0.35):
    x = t(s)
    return fade(np.sin(2 * np.pi * hz * x) + bright * np.sin(4 * np.pi * hz * x) * np.exp(-x * 9) + 0.12 * np.sin(6 * np.pi * hz * x) * np.exp(-x * 16), 0.004, tail)


def at(s):
    return int(s * RATE)


def save(name, x, peak=0.8, kbps=96):
    x = x / np.abs(x).max() * peak
    pcm = (x * 32767).astype(np.int16).tobytes()
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 's16le', '-ar', str(RATE), '-ac', '1', '-i', '-', '-b:a', f'{kbps}k', os.path.join(OUT, f'{name}.mp3')], input=pcm, check=True)


def drops(s, many, lo, hi):
    out = np.zeros(at(s))
    for _ in range(many):
        k, n = int(rng.integers(0, at(s) - 3000)), 2600
        x = np.arange(n) / RATE
        hz = rng.uniform(lo, hi)
        out[k:k + n] += rng.uniform(0.3, 1) * np.sin(2 * np.pi * (hz * x + hz * 5 * x * x)) * np.exp(-x * rng.uniform(70, 160))
    return out


save('water', add((0, fade(band(noise(0.42), 900, 5200), 0.03, 0.16)), (at(0.04), 0.55 * drops(0.4, 26, 700, 2200))))
save('fill', add((0, fade(low(noise(0.8), np.linspace(700, 2600, at(0.8))), 0.05, 0.4)), (0, 0.8 * drops(0.8, 40, 300, 1100))))
pop = t(0.12)
save('pick', add((0, np.sin(2 * np.pi * (420 * pop + 1900 * pop * pop)) * np.exp(-pop * 34)), (0, 0.5 * fade(band(noise(0.1), 1500, 6000), 0.002, 0.02))))
save('sow', add(*[(at(0.035 * k), rng.uniform(0.4, 1) * fade(band(noise(0.05), 2200, 7000), 0.001, 0.008)) for k in range(6)]))
fall = add((0, fade(low(noise(0.9), 420), 0.01, 0.3)), (at(0.02), 0.5 * fade(band(noise(0.7), 1200, 5000), 0.02, 0.22)), (0, 1.1 * fade(np.sin(2 * np.pi * 62 * t(0.5)), 0.004, 0.12)))
save('fell', fall)
save('coin', add((0, note(1318, 0.35, 0.09)), (at(0.07), note(1976, 0.5, 0.16))), 0.6)
save('no', add((0, note(196, 0.16, 0.05, 0.8)), (at(0.09), note(165, 0.22, 0.07, 0.8))), 0.6)
save('page', fade(band(noise(0.2), 1400, np.linspace(7000, 3000, at(0.2))), 0.03, 0.05), 0.5)
save('goal', add(*[(at(0.09 * k), note(hz, 0.7, 0.2)) for k, hz in enumerate((523.3, 659.3, 784, 1046.5))]), 0.6)
save('dawn', add(*[(at(0.16 * k), note(hz, 1.4, 0.42, 0.2)) for k, hz in enumerate((392, 493.9, 587.3, 784, 740, 987.8))]), 0.5)
roll = low(noise(3.2), np.linspace(900, 90, at(3.2)))
save('thunder', roll * np.interp(t(3.2), [0, 0.03, 0.25, 0.5, 0.9, 1.4, 3.2], [0, 1, 0.45, 0.8, 0.4, 0.5, 0]) * (1 + 0.4 * np.sin(t(3.2) * 23)))
# Rain, that goes round: its end is mixed into its start.
long = band(noise(5), 700, 6500) * 0.7 + 0.35 * low(noise(5), 500) + 0.3 * drops(5, 420, 900, 3200)
n = at(1)
w = np.linspace(0, 1, n)
loop = long[:-n].copy()
loop[:n] = loop[:n] * np.sqrt(w) + long[-n:] * np.sqrt(1 - w)
save('rain', loop, 0.5, 80)
