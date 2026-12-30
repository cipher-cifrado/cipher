#!/usr/bin/env python3
"""Hace las capturas del README y la tarjeta que sale al compartir el enlace de la web (requiere Playwright y Pillow).

  python3 build.py && python3 tools/gen_capturas.py
"""
import functools
import http.server
import io
import os
import threading
import time

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = "file://" + os.path.join(ROOT, "cipher.html")
CARD = """<!DOCTYPE html><meta charset="utf-8"><style>%s
body{width:1200px;height:630px;min-height:0;overflow:hidden;background-position:0 0}#banda{position:absolute;inset:0 0 auto;width:1200px;height:210px}
h1{position:absolute;left:72px;top:276px;width:600px;font-size:62px;line-height:1.08;letter-spacing:-.016em}p{position:absolute;left:72px;top:520px;font-size:27px;color:var(--tinta2)}
#s{position:absolute;right:64px;top:236px;width:360px;height:360px}</style><canvas id="banda"></canvas><h1>Cifra mensajes y ficheros sin que salgan de tu equipo</h1><p>Gratis, sin cuentas y sin conexión</p><canvas id="s"></canvas>"""

# Carpetas de mentira, en el almacenamiento privado del navegador (hace falta una dirección http)
FOLDERS = """(() => {
  const at = async (path) => { let d = await navigator.storage.getDirectory(); for (const x of path.split('/')) d = await d.getDirectoryHandle(x, { create: true }); return d; };
  window.showDirectoryPicker = (o) => at({ origen: 'Documentos', destino: 'Mi unidad' }[o.id]);
  window.put = async (path, size) => { const i = path.lastIndexOf('/'); const w = await (await (await at(path.slice(0, i))).getFileHandle(path.slice(i + 1), { create: true })).createWritable(); await w.write(new Uint8Array(size)); await w.close(); };
})()"""
SEAL = "Uint8Array.from([18, 52, 86, 120, 9, 33, 71, 5, 200, 14, 90, 41, 77, 3, 160, 62])"  # siempre el mismo sello


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def save(data, name, colors):
    path = os.path.join(ROOT, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    Image.open(io.BytesIO(data)).convert("RGB").quantize(colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(path, optimize=True)
    print("%-32s %4.0f KB" % (name, os.path.getsize(path) / 1024))


def until(page, js):
    while not page.evaluate(js):
        time.sleep(0.05)


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=server.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch()
    for scheme, tail in (("light", ""), ("dark", "-uv")):
        page = b.new_page(viewport={"width": 1240, "height": 780}, device_scale_factor=1.5, color_scheme=scheme, locale="es-ES")
        page.goto(URL)
        until(page, "() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")
        page.evaluate("() => { S.nextId = %s; }" % SEAL)
        page.fill("#texto", "Os dejo las fotos y la copia del contrato.")
        page.set_input_files("#entrada-ficheros", [{"name": n, "mimeType": "application/octet-stream", "buffer": b"x" * s} for n, s in
                                                   (("Contrato de alquiler.pdf", 184_000), ("Faro.jpg", 2_310_000), ("Playa.jpg", 3_120_000))])
        page.click("#crear-frase")
        page.evaluate("() => scrollTo(0, 0)")
        page.click("#accion")
        until(page, "() => !document.querySelector('#v-resultado').hidden")
        page.fill("#nombre-salida", "Papeles del piso")
        page.evaluate("() => { document.activeElement.blur(); scrollTo(0, 0); }")
        time.sleep(0.4)
        save(page.screenshot(), "docs/capturas/cifrado%s.png" % tail, 256)
        if scheme == "light":
            css = page.evaluate("() => document.querySelector('style').textContent")
            code = page.evaluate("() => document.querySelector('#guilloche').textContent")
        page.close()

        page = b.new_page(viewport={"width": 1240, "height": 960}, device_scale_factor=1.5, color_scheme=scheme, locale="es-ES")
        page.add_init_script(FOLDERS)
        page.goto("http://127.0.0.1:%d/cipher.html" % server.server_port)
        until(page, "() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")
        for name, size in (("DNI.jpg", 412_000), ("Contrato de alquiler.pdf", 180_000), ("Seguro del coche.pdf", 96_000), ("Nóminas/Enero.pdf", 91_000), ("Nóminas/Febrero.pdf", 92_000)):
            page.evaluate("(a) => put('Documentos/' + a[0], a[1])", [name, size])
        page.evaluate("() => { const r = C.random; let first = true; C.random = (n) => { if (!first) return r(n); first = false; return %s; }; }" % SEAL)
        page.click("[data-vista=copias]")
        page.click("text=Qué proteger")
        page.click("text=Dónde dejarla")
        until(page, "() => !!(draft.source && draft.dest)")
        page.fill("#clave-copia", "cascada-molino-rosa-tigre-humo")
        page.fill("#clave-copia-2", "cascada-molino-rosa-tigre-humo")
        page.click("text=Hacer la copia")
        until(page, "() => !!S.copy && !!S.copy.report && !S.task")
        page.evaluate("() => { S.copy.key = ''; }")
        page.evaluate("(a) => put('Documentos/' + a[0], a[1])", ["Contrato de alquiler.pdf", 184_000])
        page.click("text=Actualizar la copia")
        until(page, "() => !S.task && S.copy.report.kept === 1")
        page.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
        until(page, "() => document.querySelector('#vigila').textContent.includes('pendiente')")
        page.evaluate("() => { document.activeElement.blur(); scrollTo(0, 0); }")
        page.mouse.move(0, 0)
        time.sleep(0.4)
        save(page.screenshot(), "docs/capturas/copia%s.png" % tail, 256)
        page.close()
    page = b.new_page(viewport={"width": 1200, "height": 630}, color_scheme="light")
    page.set_content(CARD.replace("%s", css))
    page.add_script_tag(content=code)
    page.evaluate("() => document.fonts.load('800 80px Atkinson')")
    page.evaluate("""() => {
      const c = document.getElementById('s'); c.width = c.height = 720;
      const x = c.getContext('2d'), v = '#0A5C53', i = '#2C3A8C', r = '#B8456E';
      const id = Uint8Array.from([18, 52, 86, 120, 9, 33, 71, 5, 200, 14, 90, 41, 77, 3, 160, 62]);
      [[v, i, v], [r, i, r], [v, v, v], [v, i, v]].forEach((t, k) => Guilloche.draw(x, 720, [Guilloche.plan(id)[k]], t));
      const cv = document.getElementById('banda'), W = 1200, H = 210; cv.width = W * 2; cv.height = H * 2;
      const y = cv.getContext('2d'); y.scale(2, 2);
      const m = document.createElement('canvas'); m.width = 900; m.height = H; const z = m.getContext('2d');
      const size = H * 0.79; z.font = `800 ${size}px Atkinson`; z.filter = 'blur(1.2px)'; z.fillText('Cipher', 66, H * 0.735);
      const px = z.getImageData(0, 0, 900, H).data, dark = (a, b) => { a |= 0; b |= 0; return a < 0 || b < 0 || a >= 900 || b >= H ? 0 : px[(b * 900 + a) * 4 + 3] / 255; };
      const g = y.createLinearGradient(0, 0, W, 0); g.addColorStop(0, v); g.addColorStop(0.5, i); g.addColorStop(1, r); y.fillStyle = g;
      const gap = H / 29;
      for (let n = -3; n < H / gap + 3; n++) { const u = [], d = [];
        for (let a = 0; a <= W + 2; a += 1.5) { const w = n * gap + Math.sin(a / 101 + n * 0.085) * H * 0.047 + Math.sin(a / 39 + n * 0.19) * H * 0.011, t = gap * (0.085 + dark(a, w) * 0.36); u.push([a, w - t]); d.push([a, w + t]); }
        y.beginPath(); u.concat(d.reverse()).forEach(([a, w], k) => (k ? y.lineTo(a, w) : y.moveTo(a, w))); y.fill(); }
    }""")
    save(page.screenshot(), "assets/tarjeta.png", 128)
    b.close()
