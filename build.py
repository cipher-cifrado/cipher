#!/usr/bin/env python3
"""Une las piezas de src/ y vendor/ en un único cipher.html autocontenido.

Sin dependencias: solo la biblioteca estándar de Python.
  python3 build.py              -> cipher.html
  python3 build.py salida.html  -> otra ruta
"""
import base64
import datetime
import hashlib
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
P = lambda *a: os.path.join(ROOT, *a)


def text(*a):
    with open(P(*a), encoding="utf-8") as f:
        return f.read()


def b64(*a):
    with open(P(*a), "rb") as f:
        return base64.b64encode(f.read()).decode()


out_path = sys.argv[1] if len(sys.argv) > 1 else P("cipher.html")
version = text("VERSION").strip()
html = text("src", "template.html")

fonts = {
    "FONT_IS_REG": "instrument-serif-latin-400-normal.woff2",
    "FONT_IS_IT": "instrument-serif-latin-400-italic.woff2",
    "FONT_JB_400": "jetbrains-mono-latin-400-normal.woff2",
    "FONT_JB_600": "jetbrains-mono-latin-600-normal.woff2",
}
for key, name in fonts.items():
    html = html.replace("{{%s}}" % key, b64("vendor", "fonts", name))

# Icono de la pestaña: SVG y PNG embebidos como data: (la CSP permite img-src data:)
icons = {"ICON_SVG": ("assets", "icon.svg"), "ICON_PNG32": ("assets", "icon-32.png"), "ICON_PNG180": ("assets", "icon-180.png")}
for key, path in icons.items():
    assert html.count("{{%s}}" % key) == 1, key
    html = html.replace("{{%s}}" % key, b64(*path))

words = text("vendor", "eff_large_wordlist.txt").split()
assert len(words) == 7776 and len(set(words)) == 7776, "La lista EFF debe tener 7776 palabras distintas"

blocks = {
    "KAT": json.dumps(json.loads(text("src", "kat.json")), separators=(",", ":")),
    "WORDLIST": " ".join(words),
    "HASHWASM": text("vendor", "argon2.umd.min.js").strip(),
    "ENGINE": text("src", "engine.js"),
    "WORKER": text("src", "worker.js"),
    "APP": text("src", "app.js"),
}
for key, value in blocks.items():
    assert "</script" not in value.lower(), key
    assert html.count("{{%s}}" % key) == 1, key
    html = html.replace("{{%s}}" % key, value)
html = html.replace("{{VERSION}}", version)

# Textos de licencia, desde los mismos ficheros del repositorio (una sola fuente de verdad)
import html as _html
ofl_body = text("vendor", "fonts", "JetBrainsMono-OFL.txt")
ofl_body = ofl_body[ofl_body.index("This Font Software"):]
assert ofl_body == (lambda s: s[s.index("This Font Software"):])(text("vendor", "fonts", "InstrumentSerif-OFL.txt"))
licenses = {
    "LICENSE_MIT": text("LICENSE").strip(),
    "LICENSE_HASHWASM": text("vendor", "hash-wasm.LICENSE").strip(),
    "LICENSE_OFL": ("Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif)\n"
                    "Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)\n\n"
                    + ofl_body.strip()),
}
for key, value in licenses.items():
    assert html.count("{{%s}}" % key) == 1, key
    html = html.replace("{{%s}}" % key, _html.escape(value, quote=False))

# Política de seguridad: solo se ejecutan los <script> (sin type) cuya huella SHA-256 coincide,
# la página no puede abrir conexiones de red y el Worker solo puede crearse desde un blob: propio.
hashes = []
for m in re.finditer(r"<script(?P<attrs>[^>]*)>(?P<body>.*?)</script>", html, re.S):
    if "type=" in m.group("attrs"):
        continue
    digest = hashlib.sha256(m.group("body").encode("utf-8")).digest()
    hashes.append("'sha256-%s'" % base64.b64encode(digest).decode())
assert len(hashes) == 3, "Se esperaban 3 scripts ejecutables"
csp = "; ".join([
    "default-src 'none'",
    "script-src " + " ".join(hashes) + " 'wasm-unsafe-eval'",
    "worker-src blob:",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
])
html = html.replace("{{CSP}}", csp)
leftover = re.findall(r"\{\{[A-Z_0-9]+\}\}", html)
assert not leftover, leftover

# Aviso de versión y licencia (fuera de los <script>: no altera las huellas de la CSP)
notice = (
    "<!--\n"
    "  Cipher %s (%s) · cifrado AES-256-GCM + Argon2id, 100 %% local\n"
    "  https://github.com/rkarillo-tech/cipher\n\n"
    "%s\n\n"
    "  Componentes de terceros (hash-wasm, Instrument Serif, JetBrains Mono, EFF Wordlist):\n"
    "  ver «Licencia y créditos» al pie de la aplicación y\n"
    "  https://github.com/rkarillo-tech/cipher/blob/main/THIRD_PARTY_NOTICES.md\n"
    "-->\n"
) % (version, datetime.date.today().isoformat(),
     "\n".join(("  " + line).rstrip() for line in text("LICENSE").strip().splitlines()))
assert "--" not in notice[4:-4], "El aviso no puede contener '--' dentro del comentario"
assert html.startswith("<!DOCTYPE html>\n")
html = html.replace("<!DOCTYPE html>\n", "<!DOCTYPE html>\n" + notice, 1)

with open(out_path, "w", encoding="utf-8", newline="\n") as f:
    f.write(html)
size = len(html.encode("utf-8"))
print("%s: %.0f KB · v%s" % (os.path.relpath(out_path), size / 1024, version))
print("SHA-256: " + hashlib.sha256(html.encode("utf-8")).hexdigest())
