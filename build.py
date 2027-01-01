#!/usr/bin/env python3
"""Une las piezas de src/ y vendor/ en ficheros HTML que no dependen de nada.

  python3 build.py             cipher.html (para descargar) e index.html (la web, que además se puede instalar)
  python3 build.py --comprobar no escribe nada: falla si los que hay no salen de este código

Solo usa la biblioteca estándar. El resultado no lleva fecha ni nada que cambie: con el mismo código salen
siempre los mismos bytes, así que cualquiera puede comprobar que la aplicación publicada es esta.
"""
import base64
import hashlib
import html
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))


def path(*a):
    return os.path.join(ROOT, *a)


def text(*a):
    with open(path(*a), encoding="utf-8", newline="") as f:
        s = f.read()
    assert "\r" not in s, "Fin de línea de Windows en %s: cambiaría las huellas" % os.path.join(*a)
    return s


def b64(*a):
    with open(path(*a), "rb") as f:
        return base64.b64encode(f.read()).decode()


def folder(*a):
    names = sorted(n for n in os.listdir(path(*a)) if n.endswith(".js"))
    return "\n".join(text(*a, n).rstrip("\n") for n in names) + "\n"


def fill(template, values, mark=r"\{\{([A-Z_0-9]+)\}\}"):
    """Sustituye cada {{NOMBRE}}. Falla si sobra o falta alguno."""
    used = set()

    def put(m):
        used.add(m.group(1))
        return values[m.group(1)]

    out = re.sub(mark, put, template)
    assert used == set(values), sorted(set(values) - used)
    return out


def script_safe(name, code):
    """Un bloque <script> no puede contener nada que confunda al navegador sobre dónde termina."""
    assert not re.search(r"<!--|<script|</script", code, re.I), "%s contiene una marca de HTML" % name
    return code


def sha(code):
    return "'sha256-%s'" % base64.b64encode(hashlib.sha256(code.encode()).digest()).decode()


# ---------------------------------------------------------------- textos de licencia, de una sola fuente
def licences():
    names = {
        "hash-wasm": "hash-wasm (Argon2id, a partir de la implementación de referencia de Argon2 y BLAKE2)", "noble-ciphers": "noble-ciphers", "noble-hashes": "noble-hashes",
        "noble-curves": "noble-curves", "noble-post-quantum": "noble-post-quantum", "qr": "qr",
        "scure-bip39": "scure-bip39 (lista de palabras)", "zxcvbn-ts": "zxcvbn-ts (diccionarios)",
    }
    flat = lambda s: re.sub(r"\s+", " ", s.replace("“", '"').replace("”", '"').replace("’", "'")).strip().lower()
    mit = text("LICENSE").split("\n\n", 2)[2].strip()
    lines = []
    for key, name in names.items():
        lic = text("vendor", "licencias", key + ".txt")
        assert flat(mit[:200]) in flat(lic) and flat(mit[-200:]) in flat(lic), "%s ya no es MIT: revisa los créditos" % key
        owners = [line.strip() for line in lic.splitlines() if re.match(r"\s*copyright \(c\)", line, re.I)]
        lines.append("\n  ".join([name] + owners))
    ofl = {k: text("vendor", "licencias", "atkinson-hyperlegible-%s.txt" % k) for k in ("next", "mono")}
    body = lambda s: s[s.index("This Font Software is licensed"):].strip()
    assert body(ofl["next"]) == body(ofl["mono"])
    owners = [next(line for line in s.splitlines() if line.startswith("Copyright")) for s in ofl.values()]
    dic = text("vendor", "licencias", "diccionarios.txt").strip()
    return {
        "mit": mit,
        "code": "\n".join(lines),
        "all": "Con licencia MIT:\n\n%s\n\n%s\n\n\nLetra Atkinson Hyperlegible, del Braille Institute:\n\n%s\n\n%s\n\n\nDiccionarios:\n\n%s"
               % ("\n".join(lines), mit, "\n".join(owners), body(ofl["next"]), dic),
        "owners": owners,
    }


# ---------------------------------------------------------------- montaje
version = text("VERSION").strip()
assert re.fullmatch(r"\d+\.\d+\.\d+", version), "VERSION no lleva un número de versión: %r" % version
assert 'VERSION = "%s"' % version in text("cipher.py"), "cipher.py no lleva el mismo número que VERSION"
assert "## %s\n" % version in text("CAMBIOS.md"), "En CAMBIOS.md faltan las notas de la versión %s" % version
LIC = licences()
LICENSE = text("LICENSE").strip()

BASE_CSP = [
    "default-src 'none'",
    "script-src %s 'wasm-unsafe-eval'",  # solo los bloques de esta página, por su huella
    "style-src %s",
    "worker-src blob:%s",
    "img-src data: blob:%s",
    "media-src blob:",
    "frame-src blob:",
    "font-src data:",
    "connect-src 'none'",  # la página no puede hablar con nadie
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types cipher",
]


def csp(scripts, style, extra=()):
    hashes = " ".join(sha(s) for s in scripts)
    web = " 'self'" if extra else ""
    return "; ".join([BASE_CSP[0], BASE_CSP[1] % hashes, BASE_CSP[2] % sha(style), BASE_CSP[3] % web, BASE_CSP[4] % web] + BASE_CSP[5:] + list(extra))


CODE = {  # los bloques ejecutables, en orden; el sobre lleva algunos de estos mismos
    "luz": None,  # está escrito en la propia plantilla
    "vendor-core": text("vendor", "core.min.js").strip(),
    "vendor-pq": text("vendor", "pq.min.js").strip(),
    "vendor-qr": text("vendor", "qr.min.js").strip(),
    "motor": text("src", "engine.js"),
    "trabajador": text("src", "worker.js"),
    "guilloche": text("src", "guilloche.js"),
    "comun": folder("src", "comun"),
    "aplicacion": folder("src", "app"),
}
VIEWER = text("src", "sobre", "sobre.js")
FONT = b64("vendor", "fuentes", "atkinson-next.woff2")


def envelope():
    """La plantilla de los sobres. La página la completa con sus propios bloques y con el contenido cifrado."""
    css = text("src", "sobre", "estilo.css")
    inside = [CODE[k] for k in ("vendor-core", "motor", "trabajador", "guilloche", "comun")] + [VIEWER]
    credits = ("Este fichero lleva dentro parte de Cipher (MIT, %s),\n%s\n  Letra Atkinson Hyperlegible (OFL 1.1), %s\n\n%s"
               % (next(s for s in LICENSE.splitlines() if s.startswith("Copyright")), LIC["code"], LIC["owners"][0], LIC["mit"]))
    out = fill(text("src", "sobre", "plantilla.html"), {
        "CSP": csp(inside, css.replace("%%fuente%%", FONT)),
        "ICON_SVG": b64("assets", "icono.svg"),
        "CSS": css,
        "CREDITOS": credits,
    })
    assert "--" not in credits
    return json.dumps(out, ensure_ascii=False).replace("<", "\\u003c")


# Solo en la web: lo que la hace instalable y lo que enseñan WhatsApp y compañía al compartir el enlace
SITE = "https://cipher-cifrado.github.io/cipher/"
WEB_HEAD = """<link rel="manifest" href="manifest.webmanifest">
<meta property="og:title" content="Cipher">
<meta property="og:description" content="Cifra y abre mensajes y ficheros sin que salgan de tu equipo.">
<meta property="og:image" content="%sassets/tarjeta.png">
<meta property="og:url" content="%s">
<meta name="twitter:card" content="summary_large_image">
""" % (SITE, SITE)


def page(web):
    template = text("src", "template.html")
    code = dict(CODE)
    code["luz"] = re.search(r'<script id="luz">(.*?)</script>', template, re.S).group(1)
    if web:
        code["web"] = text("src", "web.js")
        template = template.replace("</body>", '<script id="web">{{WEB}}</script>\n</body>')
        template = template.replace("<style>", WEB_HEAD + "<style>", 1)
    for name, value in list(code.items()) + [("sobre", VIEWER)]:
        script_safe(name, value)
    uv = text("src", "uv.css").strip()
    css = fill(text("src", "estilo.css"), {"FONT_NEXT": FONT, "FONT_MONO": b64("vendor", "fuentes", "atkinson-mono.woff2"), "UV": uv})
    help_ = fill(text("src", "ayuda.html").rstrip("\n"), {
        "VERSION": version,
        "LICENCIA_MIT": html.escape(LICENSE, quote=False),
        "LICENCIAS": html.escape(LIC["all"], quote=False),
    })
    values = {
        "CSP": csp(code.values(), css, ("manifest-src 'self'",) if web else ()),
        "ICON_SVG": b64("assets", "icono.svg"), "ICON_PNG32": b64("assets", "icono-32.png"), "ICON_PNG180": b64("assets", "icono-180.png"),
        "CSS": css, "AYUDA": help_, "VERSION": version,
        "KAT": script_safe("kat", json.dumps(json.loads(text("src", "kat.json")), separators=(",", ":"))),
        "PALABRAS": " ".join(text("vendor", "palabras-es.txt").split()),
        "DICCIONARIO": b64("vendor", "diccionario.deflate"),
        "SOBRE_JS": VIEWER, "SOBRE_HTML": envelope(),
        "VENDOR_CORE": code["vendor-core"], "VENDOR_PQ": code["vendor-pq"], "VENDOR_QR": code["vendor-qr"],
        "ENGINE": code["motor"], "WORKER": code["trabajador"], "GUILLOCHE": code["guilloche"],
        "COMUN": code["comun"], "APP": code["aplicacion"],
    }
    if web:
        values["WEB"] = code["web"]
    out = fill(template, values)
    notice = "<!--\n  Cipher %s. Cifra y abre mensajes y ficheros sin que salgan de tu equipo.\n  https://github.com/cipher-cifrado/cipher\n\n%s\n\n" \
             "  Lleva dentro trabajo de otras personas: véase «Licencia y créditos», al final de la Ayuda.\n-->\n" \
             % (version, "\n".join(("  " + line).rstrip() for line in LICENSE.splitlines()))
    assert "--" not in notice[4:-4]
    head = "<!DOCTYPE html>\n"
    assert out.startswith(head)
    out = head + notice + out[len(head):]
    # Última comprobación, sobre el resultado: cada bloque ejecutable tiene su huella en la política
    found = re.findall(r"<script(?: id=\"[a-z-]+\")?>(.*?)</script>", out, re.S)
    assert len(found) == len(code) and all(sha(s) in values["CSP"] for s in found), "Las huellas no cuadran"
    return out


def main():
    results = {"cipher.html": page(False), "index.html": page(True)}
    if "--comprobar" in sys.argv[1:]:
        stale = [n for n, s in results.items() if not os.path.exists(path(n)) or text(n) != s]
        if stale:
            sys.exit("%s no sale de este código. Ejecuta python3 build.py" % " y ".join(stale))
    for name, s in results.items():
        if "--comprobar" not in sys.argv[1:]:
            with open(path(name), "w", encoding="utf-8", newline="\n") as f:
                f.write(s)
        print("%-12s %4.0f KB  SHA-256 %s" % (name, len(s.encode()) / 1024, hashlib.sha256(s.encode()).hexdigest()))


if __name__ == "__main__":
    main()
