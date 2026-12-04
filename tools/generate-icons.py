# PWA 아이콘 생성기 (Pillow 사용): python3 tools/generate-icons.py
import math, os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(__file__), '..', 'icons')

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

def make(size, maskable=False):
    S = size * 4  # 슈퍼샘플링 후 축소 → 부드러운 가장자리
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 배경: 짙은 남색 세로 그라데이션
    bg = Image.new('RGBA', (S, S))
    bd = ImageDraw.Draw(bg)
    for y in range(S):
        bd.line([(0, y), (S, y)], fill=lerp((20, 26, 52), (8, 10, 22), y / S) + (255,))
    mask = Image.new('L', (S, S), 0)
    md = ImageDraw.Draw(mask)
    if maskable: md.rectangle([0, 0, S, S], fill=255)
    else: md.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
    img.paste(bg, (0, 0), mask)
    cx = cy = S / 2
    R = S * (0.30 if maskable else 0.36)
    w = S * 0.045
    # 파랑→보라 그라데이션 링
    steps = 360
    for i in range(steps):
        a0 = -90 + i * 360 / steps
        col = lerp((91, 140, 255), (167, 123, 255), (math.sin(math.radians(i)) + 1) / 2)
        d.arc([cx - R, cy - R, cx + R, cy + R], a0, a0 + 360 / steps + 1, fill=col + (255,), width=int(w))
    # 시침/분침
    def hand(angle, length, width, col):
        a = math.radians(angle - 90)
        x, y = cx + math.cos(a) * length, cy + math.sin(a) * length
        d.line([(cx, cy), (x, y)], fill=col, width=int(width))
        r = width / 2
        d.ellipse([x - r, y - r, x + r, y + r], fill=col)
    hand(300, R * 0.50, w * 0.9, (235, 240, 255, 255))
    hand(60, R * 0.70, w * 0.7, (235, 240, 255, 255))
    r = w * 0.9
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(167, 123, 255, 255))
    return img.resize((size, size), Image.LANCZOS)

for s in (192, 512):
    make(s).save(os.path.join(OUT, f'icon-{s}.png'))
    make(s, True).save(os.path.join(OUT, f'icon-maskable-{s}.png'))
make(180, True).save(os.path.join(OUT, 'apple-touch-icon.png'))
make(64).save(os.path.join(OUT, 'favicon-64.png'))
print('icons ok')
