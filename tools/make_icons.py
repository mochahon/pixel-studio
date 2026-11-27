#!/usr/bin/env python3
"""Generate Pixel Studio icons: a 16x16 pixel-art character on indigo,
scaled up with nearest neighbor so the pixels stay crisp."""
from PIL import Image
import os

OUT = os.path.join(os.path.dirname(__file__), '..', 'icons')
os.makedirs(OUT, exist_ok=True)

BG = (79, 70, 229)        # indigo
BG2 = (67, 56, 202)       # darker indigo (frame)
BODY = (255, 255, 255)    # white character body
SHADE = (199, 210, 254)   # light indigo shade
EYE = (38, 38, 58)
CHEEK = (244, 164, 196)
ACCENT = (250, 204, 21)   # yellow star/sparkle

# 16x16 pixel map. '.'=bg, 'B'=bg2, 'W'=body, 'S'=shade, 'E'=eye, 'C'=cheek, 'A'=accent
MAP = [
    "BBBBBBBBBBBBBBBB",
    "B..............B",
    "B.....AA.......B",
    "B....AAAA......B",
    "B.....AA.......B",
    "B...WWWWWW.....B",
    "B..WWWWWWWW....B",
    "B..WEWWWEW.....B",
    "B..WWWWWWWW....B",
    "B..WCWWWWC.....B",
    "B...WWWWWW.....B",
    "B....SSSS......B",
    "B..............B",
    "B......A.......B",
    "B..............B",
    "BBBBBBBBBBBBBBBB",
]
COLORS = {'.': BG, 'B': BG2, 'W': BODY, 'S': SHADE, 'E': EYE, 'C': CHEEK, 'A': ACCENT}

def render(size):
    img = Image.new('RGB', (16, 16))
    px = img.load()
    for y, row in enumerate(MAP):
        for x, ch in enumerate(row):
            px[x, y] = COLORS[ch]
    return img.resize((size, size), Image.NEAREST)

def render_maskable(size):
    # character centered with generous padding on solid bg
    img = Image.new('RGB', (size, size), BG)
    inner = render(int(size * 0.72))
    img.paste(inner, ((size - inner.width) // 2, (size - inner.height) // 2))
    return img

render(512).save(os.path.join(OUT, 'icon-512.png'))
render(192).save(os.path.join(OUT, 'icon-192.png'))
render_maskable(512).save(os.path.join(OUT, 'icon-maskable-512.png'))
render(180).save(os.path.join(OUT, 'apple-touch-icon.png'))
render(152).save(os.path.join(OUT, 'icon-152.png'))
render(32).save(os.path.join(OUT, 'favicon-32.png'))
print('icons written to', OUT)
