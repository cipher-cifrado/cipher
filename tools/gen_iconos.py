#!/usr/bin/env python3
"""Dibuja el icono y saca los PNG (requiere Playwright con Chromium, y Pillow para que ocupen menos).

  python3 tools/gen_iconos.py
El icono es un sello con el ojo de una cerradura. En los tamaños grandes lleva además un guilloche, que sale de
src/guilloche.js como los de la aplicación.
"""
import base64
import io
import math
import os

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "assets")
PAPER, GREEN, NIGHT, MINT = "#EAF1EC", "#0A5C53", "#150D36", "#4FF0C0"


def scallops(n, r, bump):
    """Contorno festoneado: n arcos apoyados en una circunferencia de radio r."""
    p = [(32 + r * math.sin(2 * math.pi * i / n), 32 - r * math.cos(2 * math.pi * i / n)) for i in range(n)]
    d = "M%.2f %.2f" % p[0]
    for x, y in p[1:] + p[:1]:
        d += "A%.1f %.1f 0 0 1 %.2f %.2f" % (bump, bump, x, y)
    return d + "z"


EDGE = scallops(14, 26.6, 6.6)
HOLE = "M32 18.6a7.4 7.4 0 0 1 3.9 13.7l2.5 11.9a1.6 1.6 0 0 1-1.6 1.9H27.2a1.6 1.6 0 0 1-1.6-1.9l2.5-11.9A7.4 7.4 0 0 1 32 18.6z"
TAB = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>.a{fill:%s}.b{fill:%s}.c{fill:none;stroke:%s;stroke-width:1.7}'
       '@media(prefers-color-scheme:dark){.a{fill:%s}.b{fill:%s}.c{stroke:%s}}</style>'
       '<path class="a" d="%s"/><circle class="c" cx="32" cy="32" r="22.4"/><path class="b" d="%s"/></svg>') % (GREEN, PAPER, PAPER, MINT, NIGHT, NIGHT, EDGE, HOLE)

PAGE = """<!DOCTYPE html><style>html,body{margin:0;background:transparent}canvas,img{display:block}</style><canvas id="c"></canvas><script>%s</script><script>
window.dibuja = (size, fondo, escala) => {
  const cv = document.getElementById('c'); cv.width = cv.height = size; cv.style.width = cv.style.height = size + 'px';
  const x = cv.getContext('2d');
  if (fondo) { x.fillStyle = fondo; x.fillRect(0, 0, size, size); }
  const s = size * escala; x.translate((size - s) / 2, (size - s) / 2);
  x.save(); x.scale(s / 64, s / 64); x.fillStyle = '%s'; x.fill(new Path2D('%s')); x.restore();
  if (size > 100) {
    const id = Uint8Array.from([7, 21, 4, 99, 12, 5, 8, 30, 61, 2, 77, 19, 3, 88, 41, 6]);
    const d = s * 0.89; x.save(); x.translate((s - d) / 2, (s - d) / 2); x.globalAlpha = 0.62;
    Guilloche.draw(x, d, Guilloche.plan(id).slice(0, 1), ['#8FE3D0', '#C9F0E4', '#8FE3D0'], Math.max(0.6, d / 430)); x.restore();
  } else { x.save(); x.scale(s / 64, s / 64); x.strokeStyle = '%s'; x.lineWidth = 1.7; x.beginPath(); x.arc(32, 32, 22.4, 0, 7); x.stroke(); x.restore(); }
  x.save(); x.scale(s / 64, s / 64); x.lineJoin = 'round'; x.lineWidth = 5; x.strokeStyle = '%s'; x.fillStyle = '%s';
  const hueco = new Path2D('%s'); if (size > 100) x.stroke(hueco); x.fill(hueco); x.restore();
};
</script>"""

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "icono.svg"), "w", encoding="utf-8") as f:
        f.write(TAB)
    with open(os.path.join(ROOT, "src", "guilloche.js"), encoding="utf-8") as f:
        page_html = PAGE % (f.read().replace("%", "%%") % (), GREEN, EDGE, PAPER, GREEN, PAPER, HOLE)
    jobs = {  # nombre: (tamaño, fondo, parte del cuadro que ocupa el sello)
        "icono-32.png": (32, None, 1.0), "icono-180.png": (180, PAPER, 0.86), "icono-192.png": (192, None, 1.0),
        "icono-512.png": (512, None, 1.0), "icono-512-mascara.png": (512, PAPER, 0.74),
    }
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, (size, back, scale) in jobs.items():
            pg = browser.new_page(viewport={"width": size, "height": size}, device_scale_factor=1)
            pg.set_content(page_html)
            data = pg.evaluate("([s, b, e]) => { dibuja(s, b, e); return document.getElementById('c').toDataURL('image/png'); }", [size, back, scale])
            image = Image.open(io.BytesIO(base64.b64decode(data.split(",")[1])))
            image.convert("RGB" if back else "RGBA").quantize(64, method=Image.Quantize.MEDIANCUT if back else Image.Quantize.FASTOCTREE).save(os.path.join(OUT, name), optimize=True)
            pg.close()
        browser.close()
    print("assets/: " + ", ".join(["icono.svg", *jobs]))
