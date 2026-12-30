#!/usr/bin/env python3
"""Usa la aplicación como lo haría una persona, en un navegador de verdad.

  python3 tests/test_navegador.py                 en Chromium
  python3 tests/test_navegador.py firefox webkit  en los que se pidan
  python3 tests/test_navegador.py --solo sobre    solo las pruebas cuyo nombre contenga «sobre»

Necesita playwright (con sus navegadores) y cryptography. Durante las pruebas se vigila que la página no intente
conectarse a ningún sitio y que no haya errores en la consola.
"""
import functools
import hashlib
import http.server
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import zipfile

from playwright.sync_api import sync_playwright

AQUI = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(AQUI)
MUESTRAS = os.path.join(AQUI, "muestras")
APP = "file://" + os.path.join(RAIZ, "cipher.html")
CLAVE = "Paraguas verde, 7 gatos ñ"
fallos: list = []
hechas = 0


def ok(nombre: str, cond, extra="") -> None:
    global hechas
    hechas += 1
    print(("  bien   " if cond else "  FALLO  ") + nombre + (f"   -> {extra}" if not cond else ""), flush=True)
    if not cond:
        fallos.append(nombre)


class App:
    """Una pestaña con Cipher abierto."""

    def __init__(self, ctx, url=APP, lista=True, movil=False):
        self.p = ctx.new_page()
        self.webkit = ctx.browser.browser_type.name == "webkit"
        self.quejas: list = []
        self.salidas: list = []
        self.p.on("console", lambda m: self.quejas.append(m.text) if m.type in ("error", "warning") else None)
        self.p.on("pageerror", lambda e: self.quejas.append(str(e)))
        self.p.on("request", lambda r: self.salidas.append(r.url) if not r.url.startswith(("file:", "blob:", "data:", "http://127.0.0.1")) else None)
        self.p.goto(url)
        if lista:
            self.espera("() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")

    def espera(self, js, arg=None, segundos=60):
        fin = time.time() + segundos
        while True:
            r = self.p.evaluate(js, arg)
            if r:
                return r
            if time.time() > fin:
                raise TimeoutError(js)
            time.sleep(0.03)

    def pon(self, texto=None, ficheros=None, clave=None, repite=True):
        if ficheros:
            antes = self.p.locator("#lista li").count()
            self.p.set_input_files("#entrada-ficheros", ficheros)
            self.espera("(n) => document.querySelectorAll('#lista li').length > n", antes)
        if texto is not None:
            self.p.fill("#texto", texto)
        if clave is not None:
            self.p.fill("#clave", clave)
            if repite and self.p.is_visible("#repite"):
                self.p.fill("#repite", clave)
        return self

    def dale(self) -> str:
        """Pulsa el botón y espera. Devuelve el título del resultado, o el error."""
        self.p.click("#accion")
        return self.acaba()

    def acaba(self) -> str:
        return self.espera("""() => { const v = document.querySelector('#v-resultado'), e = document.querySelector('#error');
          if (document.querySelector('#v-proceso').hidden === false) return '';
          return !v.hidden ? document.querySelector('#t-resultado').textContent : !e.hidden ? 'ERROR ' + e.textContent : ''; }""", segundos=120)

    def titulo(self, t):
        self.espera("(t) => { const h = document.querySelector('#t-resultado'); return h && h.textContent === t; }", t)

    def baja(self, selector) -> tuple:
        with self.p.expect_download() as d:
            self.p.click(selector)
        with open(d.value.path(), "rb") as f:
            nombre = d.value.suggested_filename
            return (nombre.replace("_", " ") if self.webkit else nombre), f.read()  # Playwright cambia ahí los espacios por «_»

    def mensaje(self) -> str:
        return self.espera("() => document.querySelector('.mensaje').textContent")

    def nota(self) -> str:
        return self.p.text_content("#v-resultado .nota")

    def limpia(self):
        self.p.click("#borrar-todo")
        return self

    # Firefox comenta sus asuntos internos, y WebKit que un trabajador no puede leer ficheros en una página abierta
    # desde el disco: la aplicación lo prueba a propósito y, en ese caso, los lee desde la página.
    ESPERADAS = (r"execution of microtasks", r"Cannot load blob:null")

    def cierra(self, permitidas=()):
        malas = [q for q in self.quejas if not any(re.search(x, q) for x in (*self.ESPERADAS, *permitidas))]
        ok("sin errores en la consola", not malas, malas[:3])
        ok("sin intentos de conexión", not self.salidas, self.salidas[:3])
        self.p.close(run_before_unload=False)


def terminal(*args, clave=CLAVE, entrada=None, **env) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, os.path.join(RAIZ, "cipher.py"), *args], input=entrada, capture_output=True,
                          env={**os.environ, "CIPHER_PASSWORD": clave, "PYTHONIOENCODING": "utf-8", **env})


class Mudo(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


# ------------------------------------------------------------------------------------------- las pruebas
def t_politica(c, d):
    """La página no puede conectarse a nada ni ejecutar código que no sea suyo"""
    a = App(c)
    r = a.p.evaluate("""async () => { const o = {};
      try { await fetch('http://127.0.0.1:9/'); o.fetch = 1; } catch (e) { o.fetch = 0; }
      try { const s = document.createElement('script'); s.textContent = 'window.colado = 1'; document.body.append(s); } catch (e) { o.tt = 1; }
      o.script = !!window.colado;
      try { document.body.insertAdjacentHTML('beforeend', '<img src=x onerror="window.colado=1">'); } catch (e) { o.html = 1; }
      const i = new Image(); i.src = 'http://127.0.0.1:9/x.png'; o.img = await new Promise((r) => { i.onload = () => r(1); i.onerror = () => r(0); });
      return o; }""")
    ok("fetch bloqueado", r["fetch"] == 0)
    ok("un <script> añadido no se ejecuta", not r["script"])
    ok("las imágenes de fuera no se cargan", r["img"] == 0)
    csp = a.p.get_attribute("meta[http-equiv=Content-Security-Policy]", "content")
    ok("la política no admite nada en línea", "unsafe-inline" not in csp and "'unsafe-eval'" not in csp and "connect-src 'none'" in csp)
    a.p.close()


def t_mensaje(c, d):
    """Un texto: cifrar, copiar, pegar y abrir"""
    a = App(c)
    texto = "Reunión a las 9 ☕\n\tcon sangría, «comillas» y <b>html</b> & 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 \u202edel revés"
    ok("cifra", a.pon(texto, clave=CLAVE).dale() == "Cifrado y comprobado")
    m = a.mensaje()
    ok("el mensaje va en un bloque reconocible", m.startswith("-----BEGIN CIPHER MESSAGE-----") and m.rstrip().endswith("-----END CIPHER MESSAGE-----"))
    r = terminal("text-decrypt", entrada=m.encode())
    ok("cipher.py lo abre igual", r.stdout.decode().rstrip("\n") == texto, r.stderr.decode()[-200:])
    a.limpia()
    a.p.fill("#texto", "Mira lo que me ha llegado:\n> " + m.replace("\n", "\n> ") + "\nun saludo")
    a.espera("() => document.body.dataset.modo === 'abrir'")
    ok("lo reconoce aunque venga citado en un correo", a.p.text_content("#t-que") == "Listo para abrir")
    ok("abre", a.pon(clave=CLAVE).dale() == "Abierto")
    ok("el texto es idéntico", a.nota() == texto, repr(a.nota()))
    ok("el HTML de dentro no se interpreta", a.p.locator("#v-resultado .nota b").count() == 0)
    r = terminal("text-encrypt", "--text", "Desde la terminal ñ")
    a.limpia()
    a.p.fill("#texto", r.stdout.decode())
    a.espera("() => document.body.dataset.modo === 'abrir'")
    a.pon(clave=CLAVE).dale()
    ok("y abre lo que cifra cipher.py", a.nota() == "Desde la terminal ñ")
    a.cierra()


def t_enlace(c, d):
    """El enlace abre la aplicación con el mensaje cargado, sin dejar rastro en la dirección"""
    a = App(c)
    a.pon("Por enlace", clave=CLAVE).dale()
    m = "".join(a.mensaje().splitlines()[1:-1]).replace("+", "-").replace("/", "_").rstrip("=")
    a.p.close()
    b = App(c, APP + "#m=" + m)
    b.espera("() => document.body.dataset.modo === 'abrir'")
    ok("la dirección queda limpia", b.p.evaluate("() => location.hash") == "")
    b.pon(clave=CLAVE).dale()
    ok("abre", b.nota() == "Por enlace")
    b.cierra()


def t_ficheros(c, d):
    """Varios ficheros y una nota en un paquete; ida y vuelta con cipher.py"""
    os.makedirs(os.path.join(d, "Fotos", "Viaje"))
    contenidos = {
        "Fotos/Viaje/uno.jpg": os.urandom(300_000), "Fotos/dos.jpg": os.urandom(5), "vacío.txt": b"",
        "Declaración 2026 (final) ñ.pdf": b"%PDF-1.4 no importa", "grande.bin": os.urandom(3_500_000),
    }
    for n, b in contenidos.items():
        with open(os.path.join(d, n), "wb") as f:
            f.write(b)
    a = App(c)
    sueltos = [os.path.join(d, n) for n in contenidos if "/" not in n]
    a.p.set_input_files("#entrada-carpeta", os.path.join(d, "Fotos"))
    a.espera("() => document.querySelectorAll('#lista li').length === 2")
    ok("cifra", a.pon("Una nota", sueltos, CLAVE).dale() == "Cifrado y comprobado")
    a.p.fill("#nombre-salida", "paquete")
    nombre, enc = a.baja("text=/^Guardar \\(/")
    ok("el fichero lleva el nombre elegido", nombre == "paquete.enc", nombre)
    ruta = os.path.join(d, nombre)
    with open(ruta, "wb") as f:
        f.write(enc)
    ok("no deja ver nombres ni contenido", b"uno.jpg" not in enc and b"Declaraci" not in enc and b"no importa" not in enc)
    salida = os.path.join(d, "salida")
    r = terminal("decrypt", ruta, "-o", salida)
    ok("cipher.py saca todo idéntico", r.returncode == 0 and all(open(os.path.join(salida, n), "rb").read() == b for n, b in contenidos.items()), r.stderr.decode()[-300:])
    a.limpia()
    ok("abre", a.pon(ficheros=[ruta], clave=CLAVE).dale() == "Abierto")
    ok("la nota está", a.nota() == "Una nota")
    nombre, z = a.baja("text=Descargar todo (.zip)")
    z = zipfile.ZipFile(io.BytesIO(z))
    ok("el ZIP es correcto y está completo", z.testzip() is None and {i: z.read(i) for i in z.namelist()} == contenidos, z.namelist())
    nombre, b = a.baja('[aria-label="Guardar dos.jpg"]')
    ok("se puede guardar uno solo", (nombre, b) == ("dos.jpg", contenidos["Fotos/dos.jpg"]))
    r = terminal("encrypt", os.path.join(d, "Fotos"), "-o", os.path.join(d, "t.enc"))
    a.limpia()
    a.pon(ficheros=[os.path.join(d, "t.enc")], clave=CLAVE).dale()
    z = zipfile.ZipFile(io.BytesIO(a.baja("text=Descargar todo (.zip)")[1]))
    ok("abre lo que cifra cipher.py", {i: z.read(i) for i in z.namelist()} == {k: v for k, v in contenidos.items() if k.startswith("Fotos")}, r.stderr.decode()[-200:])
    a.cierra()


def t_separados(c, d):
    """Un fichero cifrado por cada uno, y abrirlos todos a la vez"""
    rutas = []
    for i in range(3):
        rutas.append(os.path.join(d, f"f{i}.txt"))
        with open(rutas[-1], "w") as f:
            f.write(f"contenido {i}")
    a = App(c)
    a.pon(ficheros=rutas)
    a.p.check("input[name=reparto][value=separado]", force=True)
    a.pon(clave=CLAVE).dale()
    z = zipfile.ZipFile(io.BytesIO(a.baja("text=Descargarlos juntos")[1]))
    ok("salen tres", sorted(z.namelist()) == ["f0.txt.enc", "f1.txt.enc", "f2.txt.enc"], z.namelist())
    z.extractall(d)
    a.limpia()
    a.pon(ficheros=[r + ".enc" for r in rutas], clave=CLAVE).dale()
    z = zipfile.ZipFile(io.BytesIO(a.baja("text=Descargar todo (.zip)")[1]))
    ok("se abren juntos con una sola clave", {n: z.read(n).decode() for n in z.namelist()} == {f"f{i}.txt": f"contenido {i}" for i in range(3)})
    a.cierra()


def t_claves(c, d):
    """Clave mal puesta, clave fácil, repetición y frases"""
    a = App(c)
    a.pon("x", clave="hola", repite=False)
    ok("pide repetirla", a.p.text_content("#falta") == "Falta repetir la clave." and a.p.is_disabled("#accion"))
    a.p.fill("#repite", "hole")
    ok("avisa si no coinciden", a.p.text_content("#coincide") == "No coinciden.")
    a.p.fill("#repite", "hola")
    a.p.click("#accion")
    a.espera("() => document.querySelector('#ventana').open")
    ok("avisa de una clave fácil", "fácil de adivinar" in a.p.text_content("#t-ventana"))
    a.p.click("#ventana >> text=Crear una frase")
    frase = a.espera("() => document.querySelector('#clave').value.includes('-') && document.querySelector('#clave').value")
    ok("y ofrece una frase de seis palabras", len(frase.split("-")) == 6 and not a.p.is_disabled("#accion"), frase)
    a.dale()
    m = a.mensaje()
    ok("la clave se puede volver a ver", a.p.click("#v-resultado >> text=\"Ver\"") is None and a.p.text_content(".codigo") == frase)
    a.limpia()
    a.p.fill("#texto", m)
    a.espera("() => document.body.dataset.modo === 'abrir'")
    ok("una clave mala se rechaza", a.pon(clave=frase + "x").dale().startswith("ERROR La clave no es correcta."))
    ok("la frase vale aunque se copie con mayúsculas y espacios", a.pon(clave=" " + frase.replace("-", " ").title()).dale() == "Abierto")
    a.cierra()


def t_proteccion(c, d):
    """Código de recuperación, fichero llave y nivel máximo"""
    llave = os.path.join(d, "llave.jpg")
    with open(llave, "wb") as f:
        f.write(os.urandom(20_000))
    a = App(c)
    a.pon("Muy protegido", clave=CLAVE)
    a.p.click("#mas summary")
    a.p.check("#recuperacion", force=True)
    a.p.check("#maximo", force=True)
    a.p.set_input_files("#entrada-llave", llave)
    a.espera("() => document.querySelector('#nota-llave').textContent.includes('huella')")
    ok("dice todo lo que hará falta", a.p.text_content("#hara-falta") == "El mensaje cifradoLa clave y el fichero llave «llave.jpg»O, en su lugar, el código de recuperación", a.p.text_content("#hara-falta"))
    ok("cifra", a.dale() == "Cifrado y comprobado")
    m = a.mensaje()
    codigo = a.p.text_content(".codigo >> nth=1")
    ok("el código tiene cinco grupos", re.fullmatch(r"([0-9A-Z]{5}-){4}[0-9A-Z]{5}", codigo), codigo)
    r = terminal("text-decrypt", "--keyfile", llave, entrada=m.encode())
    ok("cipher.py lo abre con clave y llave", r.stdout.decode().strip() == "Muy protegido", r.stderr.decode()[-200:])

    def abre(clave, con_llave):
        a.limpia()
        a.p.fill("#texto", m)
        a.espera("() => document.body.dataset.modo === 'abrir'")
        if con_llave:
            a.p.set_input_files("#entrada-llave", con_llave)
            a.espera("() => document.querySelector('#pide-llave').textContent.includes('Fichero llave:')")
        return a.pon(clave=clave).dale()

    ok("sin la llave no se abre", "fichero llave" in abre(CLAVE, None))
    otra = os.path.join(d, "otra.jpg")
    with open(otra, "wb") as f:
        f.write(os.urandom(20_000))
    ok("con otra llave tampoco", abre(CLAVE, otra).startswith("ERROR"))
    ok("con las dos cosas sí", abre(CLAVE, llave) == "Abierto")
    ok("con el código de recuperación, sin llave y en minúsculas", abre(codigo.lower().replace("-", " "), None) == "Abierto" and a.nota() == "Muy protegido")
    a.cierra()


def t_estropeados(c, d):
    """Ficheros tocados, cortados, de otra versión o que no son de Cipher"""
    a = App(c)
    with open(os.path.join(d, "a.bin"), "wb") as f:
        f.write(os.urandom(2_500_000))
    a.pon(ficheros=[os.path.join(d, "a.bin")], clave=CLAVE).dale()
    enc = a.baja("text=/^Guardar \\(/")[1]

    def prueba(nombre, datos):
        ruta = os.path.join(d, nombre + ".enc")
        with open(ruta, "wb") as f:
            f.write(datos)
        a.limpia()
        a.pon(ficheros=[ruta])
        if a.p.evaluate("() => document.body.dataset.modo") != "abrir":
            return "NO ES: " + a.p.text_content("#lista")
        return a.pon(clave=CLAVE).dale()

    def toca(i, v=1):
        b = bytearray(enc)
        b[i] ^= v
        return bytes(b)

    for nombre, i in (("la cabecera", 60), ("el primer bloque", 1200), ("el bloque de en medio", 1_300_000), ("el final", -3)):
        r = prueba("tocado", toca(i))
        ok(f"si se cambia un bit en {nombre}, no se abre", r.startswith("ERROR"), r)
    ok("cortado por la mitad", "incompleto" in prueba("cortado", enc[: len(enc) // 2]))
    ok("con algo añadido al final", prueba("alargado", enc + b"\0" * 40).startswith("ERROR"))
    ok("de una versión futura", "más nueva" in prueba("futuro", enc[:4] + b"\x09" + enc[5:]))
    ok("un .enc de otro programa se trata como un fichero normal", prueba("ajeno", b"Salted__" + os.urandom(500)).startswith("NO ES"))
    a.cierra()


def t_antiguos(c, d):
    """Todo lo cifrado con versiones anteriores se sigue abriendo"""
    with open(os.path.join(MUESTRAS, "muestras.json"), encoding="utf-8") as f:
        info = json.load(f)
    a = App(c)
    for nombre, m in info["muestras"].items():
        ruta = os.path.join(MUESTRAS, nombre)
        if "texto" in m:
            with open(ruta, encoding="utf-8") as f:
                a.p.fill("#texto", f.read())
            a.espera("() => document.body.dataset.modo === 'abrir'")
        else:
            a.pon(ficheros=[ruta])
        if "llave" in m:
            a.p.set_input_files("#entrada-llave", os.path.join(MUESTRAS, m["llave"]))
            a.espera("() => document.querySelector('#pide-llave').textContent.includes('Fichero llave:')")
        r = a.pon(clave=info["clave"]).dale()
        if "texto" in m:
            ok(nombre, r == "Abierto" and a.nota() == m["texto"], r)
        else:
            n, b = a.baja('#v-resultado >> text="Guardar"')
            ok(nombre, r == "Abierto" and n == m["nombre"] and hashlib.sha256(b).hexdigest() == m["sha256"], (r, n))
        a.limpia()
    a.pon(ficheros=[os.path.join(MUESTRAS, "v2-equilibrado.enc")], clave=info["clave"]).dale()
    a.p.click("text=Pasarlo al formato actual")
    a.titulo("Cifrado y comprobado")
    b = a.baja("text=/^Guardar \\(/")[1]
    ok("se pueden pasar al formato actual", b[4] == 3 and b[:4] == b"BCPH")
    a.cierra()


def t_sobre(c, d):
    """El sobre se abre solo, en una página aparte, y también dentro de la aplicación"""
    malo = os.path.join(d, '<img src=x onerror=alert(1)>.txt')
    bueno = os.path.join(d, "informe.txt")
    for r in (bueno, malo) if os.name != "nt" else (bueno,):
        with open(r, "w") as f:
            f.write("el informe")
    a = App(c)
    a.pon("Ábrelo tranquila <script>window.colado=1</script>", [bueno, malo], CLAVE).dale()
    nombre, html = a.baja("text=Crear un sobre")
    a.p.close()
    ok("es un HTML", nombre.endswith("(sobre).html") and html.startswith(b"<!DOCTYPE html>"), nombre)
    ok("sin nada a la vista", b"el informe" not in html and b"informe.txt" not in html)
    ruta = os.path.join(d, "sobre.html")
    with open(ruta, "wb") as f:
        f.write(html)
    s = App(c, "file://" + ruta, lista=False)
    s.p.fill("#clave", "no es esta")
    s.p.click("#abrir")
    s.espera("() => document.querySelector('#mensaje').textContent.includes('no es correcta')")
    ok("rechaza una clave mala", True)
    s.p.fill("#clave", CLAVE)
    s.p.click("#abrir")
    s.espera("() => document.querySelector('#abierto ul')")
    ok("enseña la nota tal cual", s.p.text_content(".nota") == "Ábrelo tranquila <script>window.colado=1</script>" and not s.p.evaluate("() => window.colado"))
    ok("los nombres raros no ejecutan nada", s.p.locator("#abierto img").count() == 0 and s.p.locator("#abierto li").count() == 2)
    with s.p.expect_download() as x:
        s.p.click("li:has-text('informe.txt') >> text=Guardar")
    ok("entrega el fichero", x.value.suggested_filename == "informe.txt" and open(x.value.path()).read() == "el informe")
    ok("su política tampoco deja salir nada", "connect-src 'none'" in s.p.get_attribute("meta[http-equiv=Content-Security-Policy]", "content"))
    s.cierra()
    with open(ruta, "wb") as f:  # alguien cambia una letra del contenido
        i = html.index(b'id="contenido">') + 2000
        f.write(html[:i] + (b"A" if html[i : i + 1] != b"A" else b"B") + html[i + 1 :])
    s = App(c, "file://" + ruta, lista=False)
    s.p.fill("#clave", CLAVE)
    s.p.click("#abrir")
    s.espera("() => /dañado|modificado|correcta/.test(document.querySelector('#mensaje').textContent)")
    ok("un sobre manipulado no se abre", s.p.is_hidden("#abierto"))
    s.p.close()
    with open(ruta, "wb") as f:
        f.write(html)
    a = App(c)
    ok("soltado en la aplicación, también se abre", a.pon(ficheros=[ruta], clave=CLAVE).dale() == "Abierto" and "tranquila" in a.nota())
    ok("un nombre peligroso se ve como texto", a.p.locator("#v-resultado .lista img").count() == 0)
    a.cierra()


def t_buzon(c, d):
    """Un buzón: crearlo, recibir algo cifrado sin clave y abrirlo"""
    a = App(c)
    a.p.click("[data-vista=buzon]")
    a.p.fill("#nombre-buzon", "Gestoría Ñ")
    a.p.fill("#clave-buzon", CLAVE)
    a.p.fill("#clave-buzon-2", CLAVE)
    a.p.click("text=Crear el buzón")
    a.espera("() => !document.querySelector('#v-buzon').hidden && document.querySelector('#t-buzon').textContent === 'Buzón de Gestoría Ñ'")
    ok("no da el enlace hasta que se guarda el fichero", a.p.locator("#v-buzon .mensaje").count() == 0)
    nombre, buzon = a.baja("text=Guardar el fichero del buzón")
    ok("el fichero va cifrado", nombre == "Buzón de Gestoría Ñ.enc" and buzon[:5] == b"BCPH\x03", nombre)
    enlace = a.p.text_content("#v-buzon .mensaje")
    sello = a.p.text_content("#v-buzon .numero")
    ok("el enlace apunta a la web", enlace.startswith("https://rkarillo-tech.github.io/cipher/#para="), enlace[:60])
    a.p.close()

    b = App(c, APP + "#" + enlace.split("#")[1])  # otra persona
    b.espera("() => !document.querySelector('#para').hidden")
    ok("quien escribe ve a quién y su sello", b.p.text_content("#t-que") == "Manda algo a Gestoría Ñ" and sello in b.p.text_content("#para"))
    ok("sin pedir ninguna clave", b.p.is_hidden("#campo-clave"))
    b.pon("Aquí van mis datos").dale()
    b.mensaje()
    enc = b.baja("text=Guardar como fichero")[1]
    b.cierra()
    with open(os.path.join(d, "para.enc"), "wb") as f:
        f.write(enc)
    with open(os.path.join(d, "buzon.enc"), "wb") as f:
        f.write(buzon)
    r = terminal("decrypt", os.path.join(d, "para.enc"), "--mailbox", os.path.join(d, "buzon.enc"), "-o", os.path.join(d, "s"), CIPHER_MAILBOX_PASSWORD=CLAVE)
    ok("cipher.py lo abre con el buzón", r.returncode == 0, r.stderr.decode()[-300:])

    a = App(c)
    a.pon(ficheros=[os.path.join(d, "para.enc")])
    ok("pide el buzón", a.p.text_content("#falta") in ("", "Falta el fichero del buzón.") and a.p.is_visible("#necesita-buzon"))
    a.p.set_input_files("#entrada-buzon", os.path.join(d, "buzon.enc"))
    ok("se abre con el buzón y su clave", a.pon(clave=CLAVE).dale() == "Abierto" and a.nota() == "Aquí van mis datos")
    a.p.click("[data-vista=buzon]")
    a.p.check("#v-buzon input[role=switch]", force=True)
    a.espera("() => localStorage.getItem('cipher.buzones')")
    ok("recordarlo no guarda la llave a la vista", "Gestoría" in a.p.evaluate("() => localStorage.getItem('cipher.buzones')"))
    a.p.evaluate("() => localStorage.removeItem('cipher.buzones')")
    a.cierra()


def t_cambiar_clave(c, d):
    """Cambiar la clave sin volver a cifrar el contenido"""
    a = App(c)
    with open(os.path.join(d, "x.bin"), "wb") as f:
        f.write(os.urandom(1_500_000))
    a.pon(ficheros=[os.path.join(d, "x.bin")], clave=CLAVE).dale()
    antes = a.baja("text=/^Guardar \\(/")[1]
    with open(os.path.join(d, "x.enc"), "wb") as f:
        f.write(antes)
    a.limpia()
    a.pon(ficheros=[os.path.join(d, "x.enc")], clave=CLAVE).dale()
    a.p.click("text=Cambiar la clave")
    a.p.fill("#nueva", "Otra clave distinta 88")
    a.p.fill("#nueva-2", "Otra clave distinta 88")
    a.p.click("#ventana .principal-b")
    a.titulo("Clave cambiada")
    luego = a.baja("text=/^Guardar \\(/")[1]
    ok("el contenido cifrado es el mismo", luego[-1_500_000:] == antes[-1_500_000:] and luego != antes)
    with open(os.path.join(d, "x2.enc"), "wb") as f:
        f.write(luego)
    a.limpia()
    ok("la clave antigua ya no vale", a.pon(ficheros=[os.path.join(d, "x2.enc")], clave=CLAVE).dale().startswith("ERROR"))
    ok("la nueva sí", a.pon(clave="Otra clave distinta 88").dale() == "Abierto")
    a.cierra()


def t_modificar(c, d):
    """Modificar algo ya cifrado y volver a cifrarlo con la misma clave"""
    a = App(c)
    a.pon("Versión 1", clave=CLAVE).dale()
    m = a.mensaje()
    a.limpia()
    a.p.fill("#texto", m)
    a.espera("() => document.body.dataset.modo === 'abrir'")
    a.pon(clave=CLAVE).dale()
    a.p.click("text=Modificar y volver a cifrar")
    a.espera("() => !document.querySelector('#v-inicio').hidden")
    ok("vuelve al formulario con todo puesto", a.p.input_value("#texto") == "Versión 1" and not a.p.is_disabled("#accion"))
    a.p.fill("#texto", "Versión 2")
    a.dale()
    r = terminal("text-decrypt", entrada=a.mensaje().encode())
    ok("se cifra con la misma clave", r.stdout.decode().strip() == "Versión 2")
    a.cierra()


def t_ver(c, d):
    """Ver sin guardar, sin que nada de dentro se ejecute"""
    svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><script>top.colado=1</script><rect width="40" height="40" fill="red"/></svg>'
    for n, t in (("a.svg", svg), ("b.html", "<script>top.colado=1</script><h1>hola</h1>"), ("c.txt", "línea ñ"), ("d.exe", "MZ")):
        with open(os.path.join(d, n), "w", encoding="utf-8") as f:
            f.write(t)
    a = App(c)
    a.pon(ficheros=[os.path.join(d, n) for n in ("a.svg", "b.html", "c.txt", "d.exe")], clave=CLAVE).dale()
    with open(os.path.join(d, "v.enc"), "wb") as f:
        f.write(a.baja("text=/^Guardar \\(/")[1])
    a.limpia()
    a.pon(ficheros=[os.path.join(d, "v.enc")], clave=CLAVE).dale()
    a.p.click('[aria-label="Ver a.svg"]')
    a.espera("() => { const i = document.querySelector('#visor img'); return i && i.complete && i.naturalWidth === 40; }")
    a.p.keyboard.press("ArrowRight")
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === '<script>top.colado=1</script><h1>hola</h1>'")
    ok("el HTML se enseña como texto", True)
    a.p.keyboard.press("ArrowRight")
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === 'línea ñ'")
    ok("se pasa de uno a otro con las flechas", a.p.text_content("#t-visor") == "c.txt")
    a.p.keyboard.press("Escape")
    ok("nada de dentro se ha ejecutado", not a.p.evaluate("() => window.colado"))
    ok("avisa de lo que puede ejecutar programas", "Puede ejecutar programas" in a.p.text_content("li:has-text('d.exe')"))
    a.cierra()


def t_borrar(c, d):
    """Borrar todo, el borrado automático y cancelar"""
    a = App(c)
    a.pon("Secreto-que-no-debe-quedar", clave=CLAVE).dale()
    a.p.click("#v-resultado >> text=\"Ver\"")
    rastro = "(s) => document.documentElement.outerHTML.includes(s) || [...document.querySelectorAll('input,textarea')].some((i) => i.value.includes(s))"
    ok("antes está", a.p.evaluate(rastro, CLAVE))
    a.limpia()
    ok("después no queda rastro", not a.p.evaluate(rastro, CLAVE) and not a.p.evaluate(rastro, "Secreto-que"))
    ok("ni en el almacenamiento", CLAVE not in a.p.evaluate("() => JSON.stringify(localStorage)"))
    a.p.close()
    p = c.new_page()
    p.clock.install()
    p.goto(APP)
    p.fill("#texto", "olvidado en la pantalla")
    p.clock.fast_forward(9 * 60_000)
    p.clock.run_for(10_000)
    ok("a los 9 minutos sigue", p.input_value("#texto") != "")
    p.clock.fast_forward(2 * 60_000)
    p.clock.run_for(10_000)
    ok("a los 10 sin tocar nada, se borra", p.input_value("#texto") == "")
    p.close()
    a = App(c)
    a.pon("x", clave=CLAVE)
    a.p.click("#accion")
    a.p.click("#cancelar")
    a.espera("() => !document.querySelector('#v-inicio').hidden")
    ok("cancelar devuelve al formulario con lo escrito", a.p.input_value("#texto") == "x" and a.p.input_value("#clave") == CLAVE)
    ok("y se puede volver a empezar", a.dale() == "Cifrado y comprobado")
    a.cierra()


def t_ajustes(c, d):
    """Tema, medidas en móvil y teclado"""
    a = App(c)
    papel = "() => getComputedStyle(document.body).backgroundColor"
    claro = a.p.evaluate(papel)
    a.p.click("#lampara")
    a.espera("() => document.documentElement.dataset.tema === 'uv'")
    ok("la lámpara cambia el tema", a.p.evaluate(papel) != claro)
    a.p.reload()
    ok("y se recuerda", a.p.evaluate("() => document.documentElement.dataset.tema") == "uv")
    a.p.evaluate("() => localStorage.clear()")
    a.p.reload()
    a.espera("() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")
    for w in (320, 390, 768, 1280):
        a.p.set_viewport_size({"width": w, "height": 800})
        sobra = a.p.evaluate("() => document.documentElement.scrollWidth - innerWidth")
        ok(f"a {w} px de ancho no hay que desplazarse de lado", sobra <= 0, sobra)
    a.pon("con el teclado", clave=CLAVE)
    a.p.focus("#texto")
    a.p.keyboard.press("Control+Enter")
    ok("Ctrl+Intro cifra", a.acaba() == "Cifrado y comprobado")
    sin = a.p.evaluate("""() => [...document.querySelectorAll('button, input, select, textarea')].filter((e) => e.type !== 'file' && !(e.labels && e.labels.length) &&
      !e.textContent.trim() && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')).map((e) => e.outerHTML.slice(0, 80))""")
    ok("todos los controles tienen nombre", not sin, sin)
    a.cierra()


def t_indice(c, d):
    """El índice de una copia abierto suelto, como en el móvil"""
    copia = os.path.join(MUESTRAS, "copia")
    a = App(c)
    ok("abre el índice", a.pon(ficheros=[os.path.join(copia, "indice.enc")], clave=CLAVE).dale() == "Copia de Cosas")
    lista = a.p.text_content("#v-resultado .lista")
    enc = re.search(r"Faro ñ\.txt([0-9a-z]{16}\.enc)", lista)
    ok("dice cómo se llama cada fichero en la copia", enc, lista)
    a.p.set_input_files("#entrada-copia", os.path.join(copia, enc.group(1)))
    a.titulo("Abierto")
    ok("y abre el descargado sin pedir la clave", a.baja('#v-resultado >> text="Guardar"') == ("Faro ñ.txt", b"un faro"))
    a.p.click("text=Volver a la lista")
    a.titulo("Copia de Cosas")
    a.p.set_input_files("#entrada-copia", os.path.join(MUESTRAS, "v2-vacio.enc"))
    a.espera("() => /no es de esta copia|no es correcta/.test(document.querySelector('#voz').textContent)")
    ok("uno ajeno se rechaza", True)
    a.limpia()
    ok("también se abre suelto, sin el índice", a.pon(ficheros=[os.path.join(copia, enc.group(1))], clave=CLAVE).dale() == "Abierto")
    a.cierra()


# Carpetas de mentira, en el almacenamiento privado del navegador: funcionan igual que las del disco y no piden permiso
CARPETAS = """(() => {
  const raiz = () => navigator.storage.getDirectory();
  const carpeta = async (ruta) => { let d = await raiz(); for (const x of ruta.split('/')) d = await d.getDirectoryHandle(x, { create: true }); return d; };
  window.elige = { origen: 'Cosas', destino: 'Nube', recuperar: 'Vuelta' };
  window.showDirectoryPicker = (o) => carpeta(elige[o.id]);
  window.pon = async (ruta, texto) => { const i = ruta.lastIndexOf('/'); const w = await (await (await carpeta(ruta.slice(0, i))).getFileHandle(ruta.slice(i + 1), { create: true })).createWritable(); await w.write(texto); await w.close(); };
  window.quita = async (ruta) => { const i = ruta.lastIndexOf('/'); await (await carpeta(ruta.slice(0, i))).removeEntry(ruta.slice(i + 1)); };
  window.mira = async (ruta) => { const o = {}; const ve = async (d, p) => { for await (const h of d.values()) if (h.kind === 'file') { const f = await h.getFile(); o[p + h.name] = [f.size, f.lastModified, f.size < 5000 ? await f.text() : '']; } else await ve(h, p + h.name + '/'); }; await ve(await carpeta(ruta), ''); return o; };
})()"""


def t_copias(c, d):
    """La copia cifrada de una carpeta, de principio a fin (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        a = App(c)
        a.p.click("[data-vista=copias]")
        ok("explica dónde se pueden hacer copias", "Chrome o Edge" in a.p.text_content("#v-copias"))
        a.cierra()
        return
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Mudo, directory=RAIZ))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    c.add_init_script(CARPETAS)
    a = App(c, "http://127.0.0.1:%d/cipher.html" % srv.server_port)
    p = a.p
    acaba = lambda: (time.sleep(0.15), a.espera("() => !S.task && !document.querySelector('#v-copias').hidden"), p.text_content("#v-copias .entrada"))[2]
    copia = lambda: p.evaluate("() => mira('Nube/Copia de Cosas')")
    p.evaluate("async () => { await pon('Cosas/a.txt', 'uno'); await pon('Cosas/Viaje/Faro ñ.txt', 'un faro'); await pon('Cosas/Viaje/vacío.dat', ''); await pon('Cosas/Thumbs.db', 'x'); await pon('Cosas/foto.jpg', new Uint8Array(1500000)); await pon('Nube/otra.txt', 'ya estaba'); }")
    p.click("[data-vista=copias]")
    p.click("text=Hacer la copia")
    ok("pide elegir las carpetas", "Falta elegir" in p.text_content("#v-copias [role=alert]"))
    p.click("text=Qué proteger")
    p.evaluate("() => { elige.destino = 'Cosas/Viaje'; }")
    p.click("text=Dónde dejarla")
    a.espera("() => document.querySelector('#v-copias [role=alert]').textContent.includes('dentro de la carpeta que quieres proteger')")
    ok("no deja meter la copia en lo que se copia", True)
    p.evaluate("() => { elige.destino = 'Nube'; }")
    p.click("text=Dónde dejarla")
    a.espera("() => !document.querySelector('#v-copias [role=alert]').textContent")
    p.fill("#clave-copia", CLAVE)
    p.fill("#clave-copia-2", CLAVE)
    p.click("#v-copias label:has-text('código de recuperación')")
    p.click("text=Hacer la copia")
    ok("la primera vez lo cifra todo", acaba().startswith("4 ficheros cifrados y comprobados"), p.text_content("#v-copias"))
    codigo = p.evaluate("() => S.copy.code")
    antes = copia()
    ok("un .enc por fichero y el índice, sin nombres a la vista", len(antes) == 5 and all(re.fullmatch(r"([0-9a-z]{16}|indice)\.enc", n) for n in antes), list(antes))
    ok("no toca lo demás", "otra.txt" in p.evaluate("() => mira('Nube')"))
    p.click("text=Actualizar la copia")
    ok("si no hay nada nuevo, no hace nada", "No había nada nuevo" in acaba())
    p.evaluate("async () => { await pon('Cosas/a.txt', 'uno cambiado'); await pon('Cosas/b.txt', 'dos'); await quita('Cosas/Viaje/vacío.dat'); }")
    p.click("text=Actualizar la copia")
    ok("después, solo lo nuevo y lo cambiado", acaba().startswith("2 ficheros cifrados y comprobados"), p.text_content("#v-copias .entrada"))
    luego = copia()
    ok("lo demás ni se reescribe", sum(1 for n in antes if luego[n][1] == antes[n][1]) == 3)
    ok("lo borrado sigue en la copia y se avisa", len(luego) == 6 and "ya no está en tu carpeta" in p.text_content("#v-copias"))
    p.click("text=Quitarlo de la copia")
    p.click("#ventana button:has-text('Quitarlos')")
    a.espera("() => !document.querySelector('#v-copias').textContent.includes('ya no está en tu carpeta')")
    ok("y se quita si se pide", len(copia()) == 5)
    p.click('[aria-label="Ver Faro ñ.txt"]')
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === 'un faro'")
    p.keyboard.press("Escape")
    ok("se puede ver un fichero suelto", a.baja('[aria-label="Guardar b.txt"]') == ("b.txt", b"dos"))
    a.limpia()
    ok("al borrar todo no queda la clave", not p.evaluate("() => !!S.copy") and "Cosas" in p.text_content("#v-copias .lista"))

    def abre(clave, boton="Abrir"):
        p.click("[data-vista=copias]")
        p.click(f'#v-copias .lista >> text="{boton}"')
        p.fill("#pide-copia", clave)
        p.keyboard.press("Enter")
        return acaba()

    abre("no es esta")
    ok("con otra clave no se abre", "no es la clave" in p.text_content("#voz") and not p.evaluate("() => !!S.copy"))
    ok("con el código de recuperación sí", "4 ficheros" in abre(codigo.lower()))
    p.evaluate("async () => { await pon('Cosas/c.txt', 'tres'); }")
    p.click("text=Actualizar la copia")
    acaba()
    a.limpia()
    abre(CLAVE)
    p.click("text=Comprobar que todo se abre")
    acaba()
    ok("lo añadido con el código se abre también con la clave", "todos los ficheros se abren" in p.text_content("#v-copias"))
    # alguien cambia dos ficheros de sitio y estropea otro
    p.evaluate("""async () => { const f = [...S.copy.copy.files.values()].map((x) => x.file); const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Nube')).getDirectoryHandle('Copia de Cosas');
      const lee = async (n) => (await (await d.getFileHandle(n)).getFile()).arrayBuffer(); const [x, y] = [await lee(f[0]), await lee(f[1])];
      await pon('Nube/Copia de Cosas/' + f[0], y); await pon('Nube/Copia de Cosas/' + f[1], x); await quita('Nube/Copia de Cosas/' + f[2]); }""")
    p.click("text=Comprobar que todo se abre")
    acaba()
    ok("detecta los cambiados de sitio y el que falta", p.locator("#v-copias .aviso li").count() == 3, p.text_content("#v-copias"))
    a.limpia()
    p.evaluate("async () => { await quita('Nube/Copia de Cosas/indice.enc'); }")
    ok("sin índice, lo rehace", "ficheros" in abre(CLAVE) and "Faltaba el índice" in p.text_content("#v-copias"), p.text_content("#voz"))
    p.click("text=Actualizar la copia")
    acaba()
    p.click("text=Comprobar que todo se abre")
    acaba()
    ok("y al actualizar queda entera otra vez", "todos los ficheros se abren" in p.text_content("#v-copias"))
    p.click("text=Recuperarlo todo")
    acaba()
    vuelta, original = p.evaluate("async () => [await mira('Vuelta'), await mira('Cosas')]")
    original.pop("Thumbs.db")
    ok("se recupera todo igual, con sus carpetas", {n: v[0::2] for n, v in vuelta.items()} == {n: v[0::2] for n, v in original.items()}, (list(vuelta), list(original)))
    ok("en la lista hay una sola copia", p.evaluate("async () => (await rememberedCopies()).length") == 1)
    a.limpia()
    # con los nombres a la vista
    p.evaluate("() => { elige.destino = 'Nube2'; }")
    p.click("[data-vista=copias]")
    p.click("text=Qué proteger")
    p.click("text=Dónde dejarla")
    p.fill("#clave-copia", CLAVE)
    p.fill("#clave-copia-2", CLAVE)
    p.click("#v-copias label:has-text('Ocultar los nombres')")
    p.click("text=Hacer la copia")
    acaba()
    ok("si se quiere, con sus nombres", {"Viaje/Faro ñ.txt.enc", "foto.jpg.enc", "indice.enc"} <= set(p.evaluate("() => mira('Nube2/Copia de Cosas')")))
    a.cierra()
    srv.shutdown()
    srv.server_close()


def t_visor(c, d):
    """Dentro de un visor que la muestra aislada, como el de algunos correos y chats"""
    p = c.new_page()
    with open(os.path.join(RAIZ, "cipher.html"), encoding="utf-8") as f:
        html = f.read()
    p.route("http://visor.prueba/**", lambda r: r.fulfill(status=200, content_type="text/html; charset=utf-8", body=html if r.request.url.endswith("app") else "<iframe sandbox='allow-scripts' src='app' width=900 height=900></iframe>"))
    p.goto("http://visor.prueba/")
    m = p.frame_locator("iframe")
    m.locator("#autotest", has_text="Comprobado").wait_for()
    ok("avisa de que conviene abrirla en su pestaña", "propia pestaña" in m.locator("#grave").text_content())
    m.locator("#texto").fill("aislado")
    m.locator("#clave").fill(CLAVE)
    m.locator("#repite").fill(CLAVE)
    m.locator("#repite").press("Enter")
    m.locator("#t-resultado", has_text="Cifrado y comprobado").wait_for()
    ok("aun así funciona", m.locator(".mensaje").text_content() is not None)
    p.close()


def t_web(c, d):
    """La versión de la web: instalable, sin conexión y con «Compartir» (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return

    class Sitio(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def translate_path(self, p):
            return super().translate_path(p.replace("/cipher/", "/", 1))

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Sitio, directory=RAIZ))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/cipher/" % srv.server_port
    a = App(c, base)
    m = c.new_cdp_session(a.p).send("Page.getAppManifest")
    ok("el manifiesto es correcto", m["url"].endswith("manifest.webmanifest") and not m["errors"], m["errors"])
    a.espera("async () => { await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller; }")
    p = c.new_page()
    p.route("**/lanza.html", lambda r: r.fulfill(status=200, content_type="text/html", body="<form method=post enctype='multipart/form-data' action='/cipher/'><input name=texto value='Compartido'><input type=file name=ficheros id=f><button>va</button></form>"))
    p.goto(base + "lanza.html")
    p.set_input_files("#f", os.path.join(MUESTRAS, "llave.bin"))
    p.click("button")
    fin = time.time() + 10
    while time.time() < fin and not (p.locator("#lista li").count() and p.input_value("#texto")):
        time.sleep(0.05)
    ok("recibe lo que se comparte", p.input_value("#texto") == "Compartido" and "llave.bin" in p.text_content("#lista"))
    ok("y no lo guarda en ningún sitio", "llave.bin" not in p.evaluate("async () => { const o = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) o.push(r.url); return o.join(); }"))
    p.close()
    srv.shutdown()
    srv.server_close()
    a.p.goto(base)
    a.espera("() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")
    ok("sin conexión sigue funcionando", a.pon("sin red", clave=CLAVE).dale() == "Cifrado y comprobado")
    a.cierra(permitidas=[r"ERR_CONNECTION_REFUSED", r"Failed to load resource"])


def main() -> int:
    args = [x for x in sys.argv[1:]]
    solo = args.pop(args.index("--solo") + 1) if "--solo" in args else ""
    navegadores = [x for x in args if not x.startswith("--")] or ["chromium"]
    pruebas = [(n[2:], f) for n, f in globals().items() if n.startswith("t_") and solo in n]
    t0 = time.time()
    with sync_playwright() as pw:
        for nav in navegadores:
            b = getattr(pw, nav).launch()
            print(f"\n{nav} {b.version}")
            for nombre, f in pruebas:
                print(f"\n{nombre}: {f.__doc__}")
                ctx = b.new_context(locale="es-ES", viewport={"width": 1280, "height": 900}, accept_downloads=True)
                try:
                    with tempfile.TemporaryDirectory() as d:
                        f(ctx, d)
                except Exception as e:  # una prueba rota no impide ver las demás
                    ok(f"{nombre} termina", False, traceback.format_exc()[-900:])
                ctx.close()
            b.close()
    print(f"\n{hechas} comprobaciones en {time.time() - t0:.0f} s. " + ("Todo correcto." if not fallos else "FALLOS: " + "; ".join(fallos)))
    return 1 if fallos else 0


if __name__ == "__main__":
    sys.exit(main())
