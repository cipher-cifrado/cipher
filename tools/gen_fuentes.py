#!/usr/bin/env python3
"""Recorta las tipografías a los caracteres y grosores que usa la aplicación.

Se eligió Atkinson Hyperlegible (Braille Institute) porque está dibujada para que no se confundan
letras parecidas: 0 y O, 1, l e I. En una aplicación de claves eso evita errores al copiarlas.

  pip install fonttools brotli
  python3 tools/gen_fuentes.py CARPETA     (con los paquetes @fontsource-variable/atkinson-hyperlegible-*)
"""
import os
import shutil
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "vendor", "fuentes")
CHARS = "".join(map(chr, range(0x20, 0x7F))) + "ÁÉÍÓÚÜÑÇÀÈÌÒÙáéíóúüñçàèìòù¡¿«»“”‘’–—…·•×€ºª°©®\u00a0"
for name, lo, hi in (("next", 400, 800), ("mono", 400, 700)):
    src = os.path.join(sys.argv[1], f"atkinson-hyperlegible-{name}")
    font = TTFont(os.path.join(src, "files", f"atkinson-hyperlegible-{name}-latin-wght-normal.woff2"))
    opt = subset.Options()
    opt.layout_features = ["kern", "ccmp", "locl", "tnum", "mark"]
    opt.flavor = "woff2"
    opt.desubroutinize = True
    s = subset.Subsetter(opt)
    s.populate(text=CHARS)
    s.subset(font)
    font = instancer.instantiateVariableFont(font, {"wght": (lo, hi)})
    path = os.path.join(OUT, f"atkinson-{name}.woff2")
    subset.save_font(font, path, opt)
    shutil.copy(os.path.join(src, "LICENSE"), os.path.join(ROOT, "vendor", "licencias", f"atkinson-hyperlegible-{name}.txt"))
    print(path, os.path.getsize(path))
