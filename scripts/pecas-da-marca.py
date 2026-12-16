"""Gera as peças da marca para o cabeçalho escuro (opção 3) a partir dos PNGs oficiais do projeto.

Uso: python scripts/pecas-da-marca.py public/brand
"""
import sys
from PIL import Image

BRAND = sys.argv[1]
INDIGO_CLARO = (139, 128, 255)   # #8B80FF: 4,3:1 sobre o navy do cabeçalho (o original, #533FFF, dá 2,3:1)

icone = Image.open(f"{BRAND}/gta-icon.png").convert("RGBA")
icone = icone.crop(icone.getbbox())
p = icone.load()
for y in range(icone.size[1]):
    for x in range(icone.size[0]):
        r, g, b, a = p[x, y]
        if a and b > r:
            p[x, y] = INDIGO_CLARO + (a,)
icone.save(f"{BRAND}/gta-icone-fundo-escuro.png", optimize=True)

logo = Image.open(f"{BRAND}/gta-logo.png").convert("RGB")
w, h = logo.size
px = logo.load()
mascara = Image.new("L", logo.size, 0)
m = mascara.load()
for y in range(h // 2, h):                      # o logotipo fica na metade de baixo; o ícone, em cima
    for x in range(w):
        r, g, b = px[x, y]
        escuro = 255 - max(r, g, b)
        if b >= r and b < 200 and r < 150 and escuro > 8:
            m[x, y] = min(255, int(escuro * 255 / (255 - 80)))
mascara = mascara.crop(mascara.getbbox())
branco = Image.new("RGBA", mascara.size, (255, 255, 255, 0))
branco.putalpha(mascara)
branco.save(f"{BRAND}/gta-logotipo-branco.png", optimize=True)
print("icone", icone.size, "logotipo", branco.size)
