#!/usr/bin/env python3
"""Pruebas de extremo a extremo de cipher.html en Chromium (Playwright).

Comprueba el autotest, texto, ficheros, compatibilidad cruzada con cipher.py,
fichero llave, formato v1, manipulación, cancelación y la ausencia de errores de CSP.

  python3 -m pip install playwright cryptography argon2-cffi
  python3 -m playwright install chromium
  python3 build.py && python3 tests/test_browser.py
"""
import hashlib
import io
import os
import struct
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import cipher as C  # noqa: E402

URL = "file://" + os.path.join(ROOT, "cipher.html")
PW = "ámbar-Vórtice-7-quimera-#nube"
FAILS = []


def check(name, ok, extra=""):
    print(("OK   " if ok else "FAIL ") + name + (("  " + extra) if extra else ""))
    if not ok:
        FAILS.append(name)


def set_pw(pg, pw, confirm=True):
    pg.fill("#password", pw)
    if confirm and pg.is_visible("#confirm"):
        pg.fill("#confirm", pw)


def wait_idle(pg, timeout=120000):
    pg.wait_for_selector("#runBtn:not(.working)", timeout=timeout)


def main():
    if not os.path.exists(os.path.join(ROOT, "cipher.html")):
        print("Falta cipher.html: ejecuta antes  python3 build.py")
        return 2
    tmp = tempfile.mkdtemp(prefix="cipher-test-")
    T = lambda n: os.path.join(tmp, n)

    data = os.urandom(3_500_000)
    open(T("datos.bin"), "wb").write(data)
    with open(T("datos.bin"), "rb") as s, open(T("datos.bin.enc"), "wb") as d:
        C.encrypt_stream(s, len(data), d, PW, {"t": "file", "n": "datos.bin"})
    b = bytearray(open(T("datos.bin.enc"), "rb").read()); b[1_500_000] ^= 4
    open(T("manipulado.bin.enc"), "wb").write(b)
    open(T("llave.jpg"), "wb").write(os.urandom(5000))
    kf = C.keyfile_digest(T("llave.jpg"))
    with open(T("datos.bin"), "rb") as s, open(T("conllave.enc"), "wb") as d:
        C.encrypt_stream(s, len(data), d, PW, {"t": "file", "n": "datos.bin"}, kf, "compat")
    # Formato v1 (versión anterior de la app)
    salt, iv = os.urandom(16), os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha256", b"clave-v1", salt, 600000, 32)
    name = b"antiguo.txt"; content = b"contenido v1 " * 500
    pt = struct.pack("<H", len(name)) + name + content
    open(T("antiguo.txt.enc"), "wb").write(b"BCPH\x01" + struct.pack("<I", 600000) + salt + iv
                                             + C.AESGCM(key).encrypt(iv, pt, None))

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(accept_downloads=True)
        pg = ctx.new_page()
        logs = []
        pg.on("console", lambda m: logs.append("[%s] %s" % (m.type, m.text)))
        pg.on("pageerror", lambda e: logs.append("[pageerror] %s" % e))
        pg.goto(URL)
        pg.wait_for_selector("#stBadge.ok, #stBadge.bad", timeout=30000)
        check("autotest 8/8", "8/8" in pg.inner_text("#stBadge"), pg.inner_text("#stBadge"))
        icons = pg.eval_on_selector_all('link[rel~="icon"], link[rel="apple-touch-icon"]', "els => els.map(e => e.href.slice(0, 22))")
        decoded = pg.evaluate("""() => Promise.all([...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map(l =>
            new Promise(r => { const i = new Image(); i.onload = () => r(i.naturalWidth > 0); i.onerror = () => r(false); i.src = l.href; })))""")
        check("icono de pestaña embebido (SVG + PNG) y válido", len(icons) == 3 and all(decoded), str(icons))
        pg.click("#licBadge"); time.sleep(0.3)
        lic = pg.inner_text("#licDetails")
        check("licencia MIT visible y completa", pg.get_attribute("#licDetails", "open") is not None
              and "Permission is hereby granted" in lic and "Rafael Karino Arillo" in lic and "SIL" in lic)

        # Texto
        msg = "Mensaje de prueba ✓ con tildes: ñandú, acción"
        pg.fill("#textInput", msg); set_pw(pg, PW)
        pg.click("#runBtn"); pg.wait_for_selector("#textResult:not([hidden])", timeout=30000)
        armored = pg.input_value("#trOut")
        check("texto cifrado con armadura", armored.startswith("-----BEGIN CIPHER MESSAGE-----"))
        out = io.BytesIO(); blob = C.dearmor(armored)
        C.decrypt_stream(io.BytesIO(blob), len(blob), out, PW)
        check("navegador -> Python (texto)", out.getvalue().decode() == msg)
        pg.fill("#textInput", armored)
        check("detecta mensaje y cambia a Desencriptar", pg.get_attribute("[data-action=decrypt]", "aria-checked") == "true")
        pg.click("#runBtn"); pg.wait_for_selector("#textResult:not([hidden]), #notice .notice", timeout=30000)
        check("texto descifrado", pg.input_value("#trOut") == msg)
        pg.fill("#password", "otra")
        pg.click("#runBtn"); pg.wait_for_selector("#notice .notice", timeout=30000)
        check("clave incorrecta detectada", "Clave incorrecta" in pg.inner_text("#notice"))

        # Ficheros: Python -> navegador, manipulado
        pg.click("#tab-file")
        pg.set_input_files("#fileInput", [T("datos.bin.enc"), T("manipulado.bin.enc")]); time.sleep(0.3)
        set_pw(pg, PW, False); pg.click("#runBtn"); wait_idle(pg)
        states = [li.get_attribute("data-state") for li in pg.query_selector_all(".fitem")]
        check("lote: bueno y manipulado", states == ["done", "err"], str(states))
        with pg.expect_download() as dl:
            pg.click(".fitem[data-state=done] .fx.dl")
        dl.value.save_as(T("out1"))
        check("Python -> navegador (fichero, nombre restaurado)", open(T("out1"), "rb").read() == data and dl.value.suggested_filename == "datos.bin")

        # Fichero llave
        pg.click("#clearFiles"); pg.set_input_files("#fileInput", [T("conllave.enc")]); time.sleep(0.3)
        pg.click("#runBtn"); wait_idle(pg)
        check("pide fichero llave", "fichero llave" in pg.inner_text(".fitem .fsub"))
        pg.click("#clearFiles"); pg.set_input_files("#fileInput", [T("conllave.enc")]); time.sleep(0.3)
        pg.set_input_files("#kfInput", T("llave.jpg")); pg.wait_for_selector("#kfInfo:not([hidden])")
        with pg.expect_download() as dl:
            pg.click("#runBtn")
        dl.value.save_as(T("out2"))
        check("descifra con fichero llave", open(T("out2"), "rb").read() == data)
        pg.click("#kfClear")

        # Formato v1
        pg.click("#clearFiles"); pg.set_input_files("#fileInput", [T("antiguo.txt.enc")]); time.sleep(0.3)
        set_pw(pg, "clave-v1", False)
        with pg.expect_download() as dl:
            pg.click("#runBtn")
        dl.value.save_as(T("out3"))
        check("abre formato v1", open(T("out3"), "rb").read() == content and dl.value.suggested_filename == "antiguo.txt")

        # Navegador -> Python (fichero)
        pg.click("#clearFiles"); pg.set_input_files("#fileInput", [T("datos.bin")]); time.sleep(0.3)
        check("detecta fichero sin cifrar", pg.get_attribute("[data-action=encrypt]", "aria-checked") == "true")
        set_pw(pg, PW)
        with pg.expect_download() as dl:
            pg.click("#runBtn")
        dl.value.save_as(T("out4.enc"))
        out = io.BytesIO(); blob = open(T("out4.enc"), "rb").read()
        meta = C.decrypt_stream(io.BytesIO(blob), len(blob), out, PW)
        check("navegador -> Python (fichero)", out.getvalue() == data and meta["n"] == "datos.bin")

        # Cancelación durante Argon2id 256 MiB
        pg.click("#clearFiles"); pg.set_input_files("#fileInput", [T("datos.bin")]); time.sleep(0.3)
        set_pw(pg, PW); pg.click("#adv summary"); pg.click("label.profile:has(input[value=max])")
        pg.click("#runBtn"); time.sleep(0.6); pg.click("#cancelBtn"); wait_idle(pg)
        check("cancelación", "cancelada" in pg.inner_text("#notice"))
        pg.click("label.profile:has(input[value=standard])")

        # Aviso de clave débil
        pg.click("#clearFiles"); pg.set_input_files("#fileInput", [T("datos.bin")]); time.sleep(0.3)
        set_pw(pg, "hola1234"); pg.click("#runBtn")
        check("aviso de clave débil", "Clave débil" in pg.inner_text("#notice"))

        check("sin errores en consola ni violaciones de CSP", not logs, "; ".join(logs))
        browser.close()

    print("\n%d fallos" % len(FAILS) if FAILS else "\nTodo correcto")
    return 1 if FAILS else 0


if __name__ == "__main__":
    raise SystemExit(main())
