#!/usr/bin/env python3
"""Genera los PNG del icono a partir de assets/icon.svg (requiere Playwright con Chromium).

  python3 tools/gen_icons.py
Produce assets/icon-32.png (pestaña, navegadores sin SVG) y assets/icon-180.png
(icono de pantalla de inicio en iOS, a sangre: iOS redondea las esquinas).
"""
import base64
import os
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
svg = open(os.path.join(ROOT, "assets", "icon.svg"), encoding="utf-8").read()
variants = {"icon-32.png": (32, svg, True), "icon-180.png": (180, svg.replace('rx="14"', 'rx="0"', 1), False)}
with sync_playwright() as p:
    browser = p.chromium.launch()
    for name, (size, source, transparent) in variants.items():
        page = browser.new_page(viewport={"width": size, "height": size}, device_scale_factor=1)
        uri = "data:image/svg+xml;base64," + base64.b64encode(source.encode()).decode()
        page.set_content('<style>html,body{margin:0;background:transparent}</style><img src="%s" width="%d" height="%d">' % (uri, size, size))
        page.screenshot(path=os.path.join(ROOT, "assets", name), omit_background=transparent)
        page.close()
    browser.close()
print("assets/icon-32.png y assets/icon-180.png generados")
