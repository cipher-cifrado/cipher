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
import shutil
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
        return self.espera("""() => { const t = document.querySelector('#v-resultado:not([hidden]) h2, #v-copias:not([hidden]) h2'), e = document.querySelector('#error');
          if (document.querySelector('#v-proceso').hidden === false) return '';
          return t ? t.textContent : !e.hidden ? 'ERROR ' + e.textContent : ''; }""", segundos=120)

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

    def imprime(self) -> str:
        """Lo que saldría en la hoja de recuperación."""
        self.p.evaluate("() => { window.impresa = ''; window.print = () => { impresa = document.querySelector('#hoja-impresa').textContent; }; }")
        self.p.click("text=Imprimir hoja de recuperación")
        return self.espera("() => impresa")

    def limpia(self):
        self.p.click("#borrar-todo")
        return self

    def pide(self, clave):
        """Escribe la clave en la ventana que la pide."""
        self.espera("() => !!document.querySelector('#ventana[open] #pide-copia')")
        self.p.fill("#pide-copia", clave)
        self.p.keyboard.press("Enter")

    def todos(self) -> dict:
        """Lo que se lee de cada fichero de la copia abierta, como al mirarlo: {ruta: texto}. De los que no están, nada."""
        return self.p.evaluate("""async () => { const s = S.copy, o = {}; for (const [n, f] of s.copy.files) if (hasEnc(s, { enc: f.file }))
          o[n] = await (await reading(s, { name: n, enc: f.file, size: f.size, mtime: f.mtime, inner: f.inner }, (sid, i) => entryBlob(s.motor, sid, i))).text().catch((e) => 'ERROR ' + e.name); return o; }""")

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


def t_dentro_de_un_texto(c, d):
    """Un .txt que lleva un mensaje cifrado y más cosas: se puede abrir el mensaje, pero al cifrarlo va entero"""
    nota = os.path.join(d, "notas.txt")
    suelto = terminal("text-encrypt", "--text", "hola").stdout.decode()
    with open(nota, "w", encoding="utf-8", newline="") as f:
        f.write("Teléfonos importantes\n\n" + suelto + "\nY una lista que no quiero perder\n")
    with open(nota, "rb") as f:
        entero = f.read()
    with open(os.path.join(d, "otra.txt"), "w") as f:
        f.write("otra")
    a = App(c)
    ok("suelto, abre el mensaje", a.pon(ficheros=[nota], clave=CLAVE).dale() == "Abierto" and a.nota() == "hola")
    a.limpia()
    a.pon(ficheros=[nota, os.path.join(d, "otra.txt")])
    ok("con otros, avisa de lo que lleva dentro", "lleva dentro un mensaje cifrado" in a.p.text_content("#mezcla"), a.p.text_content("#mezcla"))
    a.pon(clave=CLAVE).dale()
    _, enc = a.baja("text=/^Guardar \\(/")
    ruta = os.path.join(d, "dos.enc")
    with open(ruta, "wb") as f:
        f.write(enc)
    terminal("decrypt", ruta, "-o", os.path.join(d, "sale"))
    with open(os.path.join(d, "sale", "notas.txt"), "rb") as f:
        ok("y se cifra entero, no solo el mensaje", f.read() == entero)
    a.limpia()
    a.pon(ficheros=[nota])
    a.p.click("text=Cifrar el fichero entero en vez de abrir el mensaje que lleva")
    a.pon(clave=CLAVE).dale()
    _, enc = a.baja("text=/^Guardar \\(/")
    with open(ruta, "wb") as f:
        f.write(enc)
    ok("también él solo", "notas.txt" in terminal("list", ruta).stdout.decode() and terminal("decrypt", "-f", ruta, "-o", os.path.join(d, "sale")).returncode == 0 and open(os.path.join(d, "sale", "notas.txt"), "rb").read() == entero)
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
    ok("con fotos, sale por carpetas y en miniatura si se quiere", a.p.locator("#v-resultado .carpeta").count() == 1 and a.p.locator("#v-resultado .vistas").is_visible())
    a.p.fill("#busca", "dos")
    nombre, b = a.baja('[aria-label="Guardar dos.jpg"]')
    ok("se puede guardar uno solo", (nombre, b) == ("dos.jpg", contenidos["Fotos/dos.jpg"]))
    r = terminal("encrypt", os.path.join(d, "Fotos"), "-o", os.path.join(d, "t.enc"))
    a.limpia()
    a.pon(ficheros=[os.path.join(d, "t.enc")], clave=CLAVE).dale()
    z = zipfile.ZipFile(io.BytesIO(a.baja("text=Descargar todo (.zip)")[1]))
    ok("abre lo que cifra cipher.py", {i: z.read(i) for i in z.namelist()} == {k: v for k, v in contenidos.items() if k.startswith("Fotos")}, r.stderr.decode()[-200:])
    a.cierra()


def t_nombres(c, d):
    """Los nombres de dentro se guardan igual aquí que con cipher.py"""
    sys.path.insert(0, RAIZ)
    import cipher
    a = App(c)
    nombres = [".git/.env", "../../etc/passwd", "a\u202egpj.exe", "C:\\Windows\\x.txt", "con.txt", "...", "", "a/./b//c.", " a. ", "y" * 300 + ".jpeg", "👨\u200d👩\u200d👧.jpg", "a" * 239 + "👧", "sin.extension larguisima de verdad" + "z" * 300]
    aqui = a.p.evaluate("(l) => l.map(safePath)", nombres)
    alli = [cipher.safe_path(n).replace(os.sep, "/") for n in nombres]
    ok("salen los mismos", aqui == alli, [(x, y) for x, y in zip(aqui, alli) if x != y])
    # una carpeta que no admite uno de los nombres no impide guardar los demás
    ruta = os.path.join(d, "varios.enc")
    os.makedirs(os.path.join(d, "Varios"))
    for n in ("a.txt", "acceso.lnk", "z.txt"):
        with open(os.path.join(d, "Varios", n), "w") as f:
            f.write(n)
    terminal("encrypt", os.path.join(d, "Varios"), "-o", ruta)
    a.pon(ficheros=[ruta], clave=CLAVE).dale()
    a.p.evaluate("""() => { window.guardado = {}; const falla = (n) => { throw n.endsWith('.lnk') ? new TypeError("Failed to execute 'getFileHandle' on 'FileSystemDirectoryHandle': Name is not allowed.") : new DOMException('', 'NotFoundError'); };
      const carpeta = { getDirectoryHandle: async () => carpeta, removeEntry: async () => {}, getFileHandle: async (n, o) => { if (!o || n.endsWith('.lnk')) falla(n); return { getFile: async () => new File([], n), createWritable: async () => ({ write: async (b) => { guardado[n] = b.length; }, close: async () => {}, abort: async () => {} }) }; } };
      window.showDirectoryPicker = async () => carpeta; }""")
    a.p.evaluate("() => saveAll(true)")
    a.espera("() => document.querySelector('#ventana[open]')")
    ok("si uno no se puede guardar, salen los demás y se dice cuál falta", a.p.evaluate("() => guardado") == {"a.txt": 5, "z.txt": 5} and "acceso.lnk: El navegador no deja crear un fichero con ese nombre" in a.p.text_content("#ventana"), (a.p.evaluate("() => guardado"), a.p.text_content("#ventana")))
    a.p.keyboard.press("Escape")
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
    ok("dice con qué lo va a cifrar", a.p.text_content("#tipo") == "ContenidoAES-256-GCM y, encima, ChaCha20-Poly1305ClaveArgon2id, 512 MiB y 4 pasadas", a.p.text_content("#tipo"))
    ok("dice todo lo que hará falta", a.p.text_content("#hara-falta") == "El mensaje cifradoLa clave y el fichero llave «llave.jpg»O, en su lugar, el código de recuperación", a.p.text_content("#hara-falta"))
    ok("cifra", a.dale() == "Cifrado y comprobado")
    ok("y con qué lo ha cifrado", "ChaCha20-Poly1305" in a.p.text_content("#v-resultado .tipo") and "512 MiB" in a.p.text_content("#v-resultado .tipo"), a.p.text_content("#v-resultado .tipo"))
    a.p.click("#v-resultado >> text=Cómo funciona por dentro")
    ok("desde ahí se llega a la explicación", a.p.is_visible("#por-dentro table"))
    a.p.click("[data-vista=inicio]")
    ok("y se vuelve al resultado", a.p.is_visible("#v-resultado .mensaje"))
    m = a.mensaje()
    codigo = a.p.text_content(".codigo >> nth=1")
    hoja = a.imprime()
    ok("la hoja de recuperación lo lleva todo", all(x in hoja for x in (CLAVE, codigo, "llave.jpg", "AES-256-GCM y, encima, ChaCha20-Poly1305", "Argon2id, 512 MiB")), hoja)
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
    nada = os.path.join(d, "nada.jpg")
    open(nada, "wb").close()
    a.p.evaluate("document.querySelector('#voz').textContent = ''")
    a.p.set_input_files("#entrada-llave", nada)
    a.espera("() => document.querySelector('#voz').textContent.includes('está vacío')")
    ok("una llave vacía no sirve, y al abrir dice con qué se puede", "cipher.py" in a.p.text_content("#voz"), a.p.text_content("#voz"))
    ok("con las dos cosas sí", abre(CLAVE, llave) == "Abierto")
    grande = os.path.join(d, "grande.bin")
    with open(grande, "wb") as f:
        f.write(os.urandom(1000) * 40_000)
    a.limpia()
    a.pon("Con una llave grande", clave=CLAVE)
    a.p.evaluate("() => { window.visto = ''; new MutationObserver(() => { visto += document.querySelector('#falta').textContent; }).observe(document.querySelector('#falta'), { childList: true, characterData: true, subtree: true }); }")
    a.p.set_input_files("#entrada-llave", grande)
    a.espera("() => document.querySelector('#nota-llave').textContent.includes('grande.bin')")
    ok("mientras se lee una llave grande no deja cifrar", "Leyendo el fichero llave" in a.p.evaluate("visto") and a.p.is_enabled("#accion"), a.p.evaluate("visto"))
    ok("y cifra con ella", a.dale() == "Cifrado y comprobado")
    r = terminal("text-decrypt", "--keyfile", grande, entrada=a.mensaje().encode())
    ok("cipher.py también la entiende", r.stdout.decode().strip() == "Con una llave grande", r.stderr.decode()[-200:])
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
        antes = a.p.text_content("#tipo")
        r = a.pon(clave=info["clave"]).dale()
        ok(nombre + " dice con qué se cifró", antes == a.p.text_content("#v-resultado .tipo") and "AES-256-GCM" in antes and ("PBKDF2" if "compatible" in nombre else "Argon2id") in antes, antes)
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
    ok("el enlace apunta a la web", enlace.startswith("https://cipher-cifrado.github.io/cipher/#para="), enlace[:60])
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
    a.limpia()
    # con fichero llave: sigue haciendo falta
    llave = os.path.join(MUESTRAS, "llave.bin")
    con = os.path.join(d, "con.enc")
    terminal("encrypt", "--keyfile", llave, os.path.join(d, "x.bin"), "-o", con)
    a.pon(ficheros=[con])
    a.p.set_input_files("#entrada-llave", llave)
    a.espera("() => document.querySelector('#pide-llave').textContent.includes('llave.bin')")
    a.pon(clave=CLAVE).dale()
    a.p.click("text=Cambiar la clave")
    ok("avisa de que el fichero llave sigue haciendo falta", "Seguirá haciendo falta el fichero llave «llave.bin»" in a.p.text_content("#ventana"), a.p.text_content("#ventana"))
    a.p.fill("#nueva", "Otra clave distinta 88")
    a.p.fill("#nueva-2", "Otra clave distinta 88")
    a.p.click("#ventana .principal-b")
    a.titulo("Clave cambiada")
    nuevo = a.baja("text=/^Guardar \\(/")[1]
    with open(con, "wb") as f:
        f.write(nuevo)
    ok("y es verdad", terminal("verify", con, clave="Otra clave distinta 88").returncode == 1 and terminal("verify", con, "--keyfile", llave, clave="Otra clave distinta 88").returncode == 0)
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
    a.p.evaluate("() => { const o = window.setTimeout; window.esperas = []; window.setTimeout = (f, ms) => (ms === 60000 ? esperas.push(f) : o(f, ms)); }")
    a.pon("otro", clave=CLAVE).dale()
    a.baja("text=Guardar como fichero")
    dentro = "async (u) => fetch(u).then((r) => r.text(), () => '')"
    u = a.p.evaluate("() => [...urls].pop()")
    ok("lo guardado se puede terminar de descargar", a.p.evaluate("() => urls.size") == 1)
    a.p.evaluate("() => esperas.pop()()")
    ok("y al minuto se suelta de la memoria", a.p.evaluate("() => urls.size") == 0 and a.p.evaluate("(u) => new Promise((r) => { const i = document.createElement('iframe'); i.onload = () => r(!i.contentDocument || !i.contentDocument.body.textContent); i.src = u; document.body.append(i); setTimeout(() => r(true), 700); })", u))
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
    ok("y al volver se lee por qué", "ha borrado la pantalla" in p.text_content("#nota") and p.is_visible("#nota"))
    p.keyboard.press("Tab")
    ok("hasta que se toca algo", not p.is_visible("#nota"))
    p.fill("#texto", "otra vez")
    p.clock.fast_forward(9 * 60_000 + 5_000)
    p.clock.run_for(6_000)
    ok("un minuto antes, avisa", "En un minuto" in p.text_content("#voz"), p.text_content("#voz"))
    p.mouse.move(300, 300)
    p.mouse.move(320, 320)
    p.clock.run_for(90_000)
    ok("y basta con mover el ratón", p.input_value("#texto") == "otra vez")
    p.evaluate("() => { const v = document.createElement('video'); Object.defineProperty(v, 'paused', { value: false }); document.body.append(v); }")
    p.clock.fast_forward(15 * 60_000)
    p.clock.run_for(10_000)
    ok("viendo un vídeo no se borra", p.input_value("#texto") == "otra vez")
    p.close()
    a = App(c)
    a.pon("x", clave=CLAVE)
    a.p.click("#accion")
    a.p.click("#cancelar")
    a.espera("() => !document.querySelector('#v-inicio').hidden")
    ok("cancelar devuelve al formulario con lo escrito", a.p.input_value("#texto") == "x" and a.p.input_value("#clave") == CLAVE)
    ok("y se puede volver a empezar", a.dale() == "Cifrado y comprobado")
    a.limpia()
    a.p.evaluate("() => localStorage.setItem('cipher.v2', JSON.stringify({ words: 1, lock: 'x', speed: -3 }))")
    a.p.reload()
    ok("no se fía de unos ajustes que otro haya tocado", a.p.evaluate("() => [prefs.words, prefs.lock, prefs.speed]") == [5, 10, 0])
    a.p.evaluate("() => localStorage.clear()")
    a.p.reload()
    a.espera("() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")
    # un .enc que se abre con doble clic mientras hay otra cosa en pantalla
    a.pon(ficheros=[os.path.join(MUESTRAS, "llave.bin")], clave=CLAVE).dale()
    llega = "() => receive([{ file: new File(['nuevo'], 'nuevo.txt') }])"
    a.p.evaluate("() => { window.p = (%s)(); }" % llega)
    ok("si llega algo y hay un resultado sin guardar, pregunta", "Aún no has guardado" in a.p.text_content("#ventana"), a.p.text_content("#ventana"))
    a.p.click('#ventana >> text="Volver"')
    ok("y se puede volver a él", a.p.is_visible("#v-resultado"))
    a.p.evaluate("() => { window.p = (%s)(); }" % llega)
    a.p.click("text=Seguir sin guardarlo")
    a.espera("() => document.querySelector('#lista').textContent.includes('nuevo.txt')")
    a.p.click("[data-vista=ayuda]")
    a.p.evaluate(llega)
    a.espera("() => document.querySelectorAll('#lista li').length === 1 && !document.querySelector('#v-inicio').hidden")
    ok("esté lo que esté en pantalla, se ve lo que llega", True)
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
    """El índice de una copia, suelto o con sus ficheros, desde «Cifrar o abrir»"""
    copia = os.path.join(MUESTRAS, "copia")
    a = App(c)
    ok("abre el índice", a.pon(ficheros=[os.path.join(copia, "indice.enc")], clave=CLAVE).dale() == "Copia de Cosas")
    ok("en «Copias», con sus carpetas", "Viaje" in a.p.text_content("#v-copias .carpeta") and not a.p.locator(".vistas").is_visible())
    ok("y sin nada que la cambie", not a.p.locator("#v-copias >> text=/Actualizar|Eliminar|Recuperar|Cambiar la clave/").count())
    a.p.fill("#busca", "faro")
    lista = a.p.text_content("#v-copias .lista")
    enc = re.search(r"Faro ñ\.txt([0-9a-z]{16}\.enc)", lista)
    ok("dice cómo se llama cada fichero en la copia", enc, lista)
    a.p.set_input_files("#entrada-copia", os.path.join(copia, enc.group(1)))
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === 'un faro'")
    ok("y enseña el descargado sin pedir la clave", a.baja('#visor [aria-label="Guardar"]') == ("Faro ñ.txt", b"un faro"))
    ok("no ofrece eliminarlo", not a.p.locator('#visor [aria-label="Eliminar"]').count())
    a.p.keyboard.press("Escape")
    ok("en la lista quedan los elegidos", a.p.locator(".explorador .lista li").count() == 1 and a.p.locator('[aria-label="Guardar Faro ñ.txt"]').count() == 1)
    a.p.click("text=Quitar los filtros")
    ok("y los demás, para copiar su nombre", "Copiar el nombre que tiene lista.txt en la copia" in a.p.inner_html(".explorador .lista"))
    a.p.set_input_files("#entrada-copia", os.path.join(MUESTRAS, "v2-vacio.enc"))
    a.espera("() => /no es de esta copia|no es correcta/.test(document.querySelector('#voz').textContent)")
    ok("uno ajeno se rechaza", True)
    a.p.set_input_files("#entrada-copia", [os.path.join(copia, n) for n in os.listdir(copia)])
    a.espera("() => S.copy.copy.given.size === 2")
    ok("con todos, no hace falta distinguir los elegidos", "Los elegidos" not in a.p.text_content(".explorador") and a.todos() == {"Viaje/Faro ñ.txt": "un faro", "lista.txt": "pan y leche"}, a.todos())
    a.limpia()
    ok("también se abre suelto, sin el índice", a.pon(ficheros=[os.path.join(copia, enc.group(1))], clave=CLAVE).dale() == "Abierto")
    a.limpia()
    # el de otra con versiones anteriores y un cambio de clave que se cortó
    copia = os.path.join(MUESTRAS, "copia-a-medias")
    ok("abre el de una copia a medias", a.pon(ficheros=[os.path.join(copia, "indice.enc")], clave=CLAVE).dale() == "Copia de Casa")
    a.p.click('[aria-label="Versiones anteriores de lista.txt"]')
    viejas = re.findall(r"[0-9a-z]{16}\.enc", a.p.text_content("#ventana"))
    ok("dice cómo se llaman las versiones anteriores", len(viejas) == 2 and all(os.path.exists(os.path.join(copia, n)) for n in viejas), a.p.text_content("#ventana"))
    a.p.keyboard.press("Escape")
    a.p.set_input_files("#entrada-copia", [os.path.join(copia, n) for n in os.listdir(copia) if n != "indice.enc"])
    a.espera("() => S.copy.copy.given && S.copy.copy.given.size === 6")
    abre = a.todos()
    ok("y se abren todos, los que tienen la clave nueva y los que no", len(abre) == 4 and not any(x.startswith("ERROR") for x in abre.values()), abre)
    a.limpia()
    # todo a la vez, como al marcarlo en la carpeta de Drive desde el móvil, y con uno renombrado y otro que no toca
    copia = os.path.join(d, "Copia de Casa")
    shutil.copytree(os.path.join(MUESTRAS, "copia-a-medias"), copia)
    n = sorted(x for x in os.listdir(copia) if x != "indice.enc")[0]
    os.rename(os.path.join(copia, n), os.path.join(copia, n[:-4] + " (1).enc"))
    shutil.copy(os.path.join(MUESTRAS, "v2-vacio.enc"), copia)
    a.pon(ficheros=[os.path.join(copia, x) for x in os.listdir(copia)], clave=CLAVE)
    ok("el índice y los demás a la vez: solo se enseña el índice", a.p.locator("#lista li").count() == 1 and "Y 7 ficheros de la copia" in a.p.text_content("#resumen"), a.p.text_content("#hoja"))
    a.dale()
    a.espera("() => S.copy.copy.given && S.copy.copy.given.size === 6")
    a.espera("() => document.querySelector('#voz').textContent.includes('no es de esta copia')")
    ok("reconoce el renombrado y avisa del que no es", True)
    ok("en «Cifrar o abrir» no queda nada", a.p.evaluate("() => !S.session && !S.items.length && !S.given.length && !ui.clave.value"))
    a.p.evaluate("() => { window.suelto = S.copy; }")
    a.limpia()
    ok("al borrar todo se olvida también", a.p.evaluate("() => suelto.motor.closed && suelto.copy.closed && !suelto.thumbs && !S.copy"))
    a.cierra()


def t_leer(c, d):
    """Una copia donde solo se puede leer: se elige su carpeta en la ventana del navegador"""
    c.add_init_script("delete window.showDirectoryPicker")
    a = App(c)
    p = a.p
    carpeta = lambda ruta: p.set_input_files("#entrada-copia-carpeta", ruta)
    aviso = lambda: a.espera("() => document.querySelector('#ventana[open]') && document.querySelector('#ventana').textContent")
    p.click("[data-vista=copias]")
    a.espera("() => !!document.querySelector('#v-copias .pasos')")
    ok("cuenta los pasos, y dónde se hacen", "Elegir la carpeta" in p.text_content("#v-copias") and "Chrome o Edge" in p.text_content("#v-copias"))
    p.click("#v-copias >> text=Más ayuda para verla")
    ok("y lleva a su ayuda", p.locator("#ayuda-movil").get_attribute("open") is not None and p.is_visible("#v-ayuda"))
    p.click("[data-vista=copias]")

    nube = os.path.join(d, "Nube")
    for de, a_ in (("copia", "Copia de Cosas"), ("copia-movida", "Copia de Casa")):
        shutil.copytree(os.path.join(MUESTRAS, de), os.path.join(nube, a_))
    os.makedirs(os.path.join(nube, "Otra"))
    with open(os.path.join(nube, "Otra", "nota.txt"), "w") as f:
        f.write("nada que ver")
    carpeta(os.path.join(nube, "Copia de Cosas"))
    ok("dice de cuál es la clave que pide", "Copia de Cosas" in aviso())
    a.pide("no es esta")
    a.espera("() => /no es la clave/.test(document.querySelector('#ventana').textContent)")
    ok("con una clave mala, vuelve a pedirla", True)
    a.pide(CLAVE)
    a.espera("() => !!S.copy && !S.task")
    ok("se abre entera", a.todos() == {"Viaje/Faro ñ.txt": "un faro", "lista.txt": "pan y leche"}, a.todos())
    ok("para mirar, sin nada que la cambie", not p.locator("#v-copias >> text=/Actualizar|Eliminar|Recuperar|Cambiar la clave/").count() and p.locator(".vistas").is_visible())
    p.click(".carpeta .abre")
    p.click('.explorador [aria-label="Ver Faro ñ.txt"]')
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === 'un faro'")
    ok("y se ve lo que hay dentro de sus carpetas", True)
    p.keyboard.press("Escape")
    p.click("#v-copias >> text=Cerrar la copia")
    a.espera("() => !S.copy && !!document.querySelector('#v-copias .pasos')")

    # con los nombres a la vista, en subcarpetas y con ficheros que se han movido
    carpeta(nube)
    ok("si en la carpeta hay varias copias, pregunta cuál", "Copia de Casa" in aviso() and "Copia de Cosas" in aviso())
    p.click("#ventana button:has-text('Copia de Casa')")
    a.pide(CLAVE)
    a.espera("() => !!S.copy && !S.task")
    todo = a.todos()
    ok("encuentra cada fichero en su sitio", todo == {"lista.txt": "otra lista", "Casa/la compra.txt": "pan y leche", "Fotos/2026/Faro ñ.txt": "un faro"}, todo)
    p.click("#v-copias >> text=Cerrar la copia")

    # lo que no vale
    carpeta(os.path.join(nube, "Otra"))
    ok("en otra carpeta, dice que ahí no está", "no hay ninguna copia" in aviso())
    p.click("#ventana button:has-text('Cancelar')")
    os.remove(os.path.join(nube, "Copia de Cosas", "indice.enc"))
    carpeta(os.path.join(nube, "Copia de Cosas"))
    ok("y sin el índice, que es lo que falta", "indice.enc" in aviso())
    p.click("#ventana button:has-text('Cancelar')")
    sueltos = [os.path.join(nube, "Copia de Cosas", n) for n in os.listdir(os.path.join(nube, "Copia de Cosas"))]
    p.set_input_files("#entrada-copia", sueltos)
    ok("con ficheros sueltos y sin el índice, también", "Falta «indice.enc»" in aviso())
    p.click("#ventana button:has-text('Abrir solo esos')")
    a.espera("() => document.querySelectorAll('#lista li').length === 2")
    ok("pero se pueden abrir sin él", a.pon(clave=CLAVE).dale() == "Abierto")
    a.cierra()


# Carpetas de mentira, en el almacenamiento privado del navegador: funcionan igual que las del disco y no piden permiso
CARPETAS = """(() => {
  const raiz = () => navigator.storage.getDirectory();
  const carpeta = async (ruta) => { let d = await raiz(); for (const x of ruta.split('/')) d = await d.getDirectoryHandle(x, { create: true }); return d; };
  window.elige = { origen: 'Cosas', destino: 'Nube', recuperar: 'Vuelta', copia: 'Nube/Copia de Cosas' };
  window.showDirectoryPicker = (o) => carpeta(elige[o.id]);
  window.pon = async (ruta, texto) => { const i = ruta.lastIndexOf('/'); const w = await (await (await carpeta(ruta.slice(0, i))).getFileHandle(ruta.slice(i + 1), { create: true })).createWritable(); await w.write(texto); await w.close(); };
  window.quita = async (ruta) => { const i = ruta.lastIndexOf('/'); await (await carpeta(ruta.slice(0, i))).removeEntry(ruta.slice(i + 1), { recursive: true }); };
  window.mueve = async (de, a) => { const i = de.lastIndexOf('/'), j = a.lastIndexOf('/'); await (await (await carpeta(de.slice(0, i))).getFileHandle(de.slice(i + 1))).move(await carpeta(a.slice(0, j)), a.slice(j + 1)); };
  window.carpeta = carpeta;
  window.mira = async (ruta) => { const o = {}; const ve = async (d, p) => { for await (const h of d.values()) if (h.kind === 'file') { const f = await h.getFile(); o[p + h.name] = [f.size, f.lastModified, f.size < 5000 ? await f.text() : '']; } else await ve(h, p + h.name + '/'); }; await ve(await carpeta(ruta), ''); return o; };
})()"""


class Copias(App):
    """La pantalla «Copias», con carpetas de mentira."""

    def __init__(self, c, mas=""):
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Mudo, directory=RAIZ))
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        c.add_init_script(CARPETAS + ";" + mas)
        super().__init__(c, "http://127.0.0.1:%d/cipher.html" % self.srv.server_port)

    def cierra(self, permitidas=()):
        super().cierra(permitidas)
        self.srv.shutdown()
        self.srv.server_close()

    def haz(self, js, *args):
        return self.p.evaluate("async (a) => { %s }" % js, list(args))

    def mete(self, ficheros, carpeta="Cosas"):
        for n, t in ficheros.items():
            self.haz("await pon(a[0], a[1])", f"{carpeta}/{n}", t)

    def saca(self, *nombres, carpeta="Cosas"):
        for n in nombres:
            self.haz("await quita(a[0])", f"{carpeta}/{n}")

    def mueve(self, *pares):
        for de, a in pares:
            self.haz("await mueve(a[0], a[1])", f"Cosas/{de}", f"Cosas/{a}")

    def ventana(self) -> str:
        self.espera("() => document.querySelector('#ventana').open")
        return self.p.text_content("#ventana")

    def recupera(self, texto="Recuperarlo todo", donde="En otra carpeta") -> str:
        """Pulsa un botón de recuperar y contesta dónde. Devuelve lo que preguntaba."""
        self.p.click(f"#v-copias >> text={texto}")
        dice = self.ventana()
        self.p.click(f"#ventana button:has-text('{donde}')")
        time.sleep(0.15)
        return dice

    def indice(self) -> dict:
        """Lo que lleva escrito el índice de la copia abierta."""
        return self.haz("const c = S.copy.copy, m = new Motor(true), p = await m.call('open', { source: await fileAt(c.dest, INDEX), creds: { masters: c.masters } }); const t = await (await entryBlob(m, p.sid, 0)).text(); m.close(); return JSON.parse(t);")

    def exporta(self, carpeta):
        """Deja en el disco los .enc de la copia, para abrirlos con cipher.py."""
        for n in self.nube():
            b = self.haz("return [...new Uint8Array(await (await fileAt(S.copy.copy.dest, a[0])).arrayBuffer())]", n)
            os.makedirs(os.path.dirname(os.path.join(carpeta, n)), exist_ok=True)
            with open(os.path.join(carpeta, n), "wb") as f:
                f.write(bytes(b))

    def hecho(self) -> str:
        time.sleep(0.15)
        self.espera("() => !S.task && !document.querySelector('#v-copias').hidden && !document.querySelector('dialog[open]')")
        return self.p.text_content("#v-copias .entrada")

    def crea(self, clave=CLAVE, codigo=False, a_la_vista=False) -> str:
        p = self.p
        p.click("[data-vista=copias]")
        p.click("#v-copias >> text=Qué proteger")
        p.click("#v-copias >> text=Dónde dejarla")
        self.espera("() => !!(draft.source && draft.dest)")
        p.fill("#clave-copia", clave)
        p.fill("#clave-copia-2", clave)
        if codigo:
            p.click("#v-copias label:has-text('código de recuperación')")
        if a_la_vista:
            p.click("#v-copias label:has-text('Ocultar los nombres')")
        p.click("#v-copias >> text=Hacer la copia")
        if codigo:
            p.click("text=Ya lo tengo")
        return self.hecho()

    def pulsa(self, texto) -> str:
        self.p.click(f"#v-copias >> text={texto}")
        return self.hecho()

    def actualiza(self) -> str:
        """Pone la copia al día. Si Cipher no escribe en ella hasta que se le diga, se le dice."""
        return self.pulsa("Seguir con esta" if self.p.evaluate("() => S.copy.copy.held") else "Actualizar la copia")

    def comprueba(self) -> bool:
        self.pulsa("Comprobar que todo se abre")
        return "todos los ficheros se abren" in self.p.text_content("#v-copias")

    def abre(self, clave, boton="Abrir") -> str:
        p = self.p
        p.click("[data-vista=copias]")
        p.click(f'#v-copias .lista >> text="{boton}"')
        p.fill("#pide-copia", clave)
        p.keyboard.press("Enter")
        time.sleep(0.15)
        self.espera("() => !S.task && !document.querySelector('#v-copias').hidden")
        return p.text_content("#v-copias .entrada")

    def dentro(self) -> dict:
        """Lo que hay cifrado en la copia abierta: {ruta: texto} y, de las versiones anteriores, {ruta: [textos]}."""
        return self.haz("""const c = S.copy.copy, m = new Motor(true), o = { ahora: {}, antes: {} };
          const lee = async (n, f) => { const p = await c.open(m, n, f); return (await entryBlob(m, p.sid, 0)).text(); };
          for (const [n, f] of c.files) o.ahora[n] = await lee(n, f);
          for (const f of c.old) (o.antes[f.path] = o.antes[f.path] || []).push(await lee(f.path, f));
          m.close(); return o;""")

    def nube(self, carpeta="Nube/Copia de Cosas") -> dict:
        """Lo que hay en la carpeta de la copia, menos el índice de la vez anterior."""
        return {n: x for n, x in self.haz("return await mira(a[0])", carpeta).items() if n != "indice anterior.enc"}


# La nube, como la da el móvil: la lista de una carpeta sale a medias las primeras veces, y los ficheros solo se dejan leer seguidos
NUBE = """(() => {
  window.nube = { vueltas: 2, leidos: [], fallan: new Set(), callan: new Set() };
  const vistas = new Map();
  const seguido = (f) => ({ name: f.name, size: f.size, lastModified: f.lastModified, arrayBuffer: () => (nube.callan.has(f.name) ? new Promise(() => {}) : f.arrayBuffer()), stream: () => (nube.atasco ? new ReadableStream() : f.stream()), slice() { throw new DOMException('solo seguido', 'NotReadableError'); } });
  const lejos = (h, ruta) => (h.kind === 'file' ? { kind: 'file', name: h.name, getFile: async () => { nube.leidos.push(h.name); if ((nube.corte && h.name !== 'indice.enc') || nube.fallan.has(h.name)) throw new DOMException('', 'NotReadableError'); return seguido(await h.getFile()); } } : { kind: 'directory', name: h.name,
    async *values() {
      const n = (vistas.get(ruta) || 0) + 1;
      vistas.set(ruta, n);
      let k = 0;
      for await (const x of h.values()) if (n > nube.vueltas || (n > 1 && k++ % 2)) yield lejos(x, ruta + '/' + x.name);
    } });
  const de_verdad = window.showDirectoryPicker;
  window.showDirectoryPicker = async (o) => { const h = await de_verdad(o); return nube.vueltas ? lejos(h, h.name) : h; };
})()"""


class Movil(Copias):
    """Un móvil con Android: ahí las copias solo se leen."""

    def __init__(self, c):
        self.ctx = c.browser.new_context(locale="es-ES", viewport={"width": 390, "height": 844}, accept_downloads=True, has_touch=True,
                                         user_agent="Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36")
        super().__init__(self.ctx, NUBE)

    def cierra(self, permitidas=()):
        super().cierra(permitidas)
        self.ctx.close()

    def sincroniza(self, otro):
        """La copia que ha hecho otro ordenador llega entera a la nube del móvil."""
        with tempfile.TemporaryDirectory() as d:
            otro.exporta(d)
            if self.haz("return hasFolder(await carpeta('Nube'), 'Copia de Cosas')"):
                self.haz("await quita('Nube/Copia de Cosas')")
            for de, _, ficheros in os.walk(d):
                for n in ficheros:
                    with open(os.path.join(de, n), "rb") as f:
                        self.haz("await pon('Nube/Copia de Cosas/' + a[0], new Uint8Array(a[1]))", os.path.relpath(os.path.join(de, n), d).replace(os.sep, "/"), list(f.read()))
        self.haz("nube.leidos.length = 0")

    def lista_copias(self) -> str:
        self.p.click("[data-vista=copias]")
        time.sleep(0.3)
        return self.p.text_content("#v-copias .lista") if self.p.locator("#v-copias .lista").count() else ""

    def recarga(self):
        self.p.reload()
        self.espera("() => document.querySelector('#autotest').textContent.startsWith('Comprobado')")

    def lista(self):
        """Espera a que haya una copia abierta y nada en marcha."""
        time.sleep(0.2)
        self.espera("() => !!S.copy && !S.task && !document.querySelector('#v-copias').hidden && !document.querySelector('dialog[open]')")


def t_copias(c, d):
    """La copia cifrada de una carpeta, de principio a fin (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        a = App(c)
        a.p.click("[data-vista=copias]")
        ok("explica dónde se pueden hacer copias", "Chrome o Edge" in a.p.text_content("#v-copias"))
        a.cierra()
        return
    a = Copias(c)
    p = a.p
    a.mete({"a.txt": "uno", "Viaje/Faro ñ.txt": "un faro", "Viaje/vacío.dat": "", "Thumbs.db": "x", ".oculto/.env": "con punto", "medias.zip.crdownload": "a medio bajar"})
    a.haz("await pon('Cosas/foto.jpg', new Uint8Array(1500000)); await pon('Nube/otra.txt', 'ya estaba');")
    p.click("[data-vista=copias]")
    p.click("#v-copias >> text=Hacer la copia")
    ok("pide elegir las carpetas", "Falta elegir" in p.text_content("#v-copias .ojo[role=alert]"))
    p.click("#v-copias >> text=Qué proteger")
    p.evaluate("() => { elige.destino = 'Cosas/Viaje'; }")
    p.click("#v-copias >> text=Dónde dejarla")
    a.espera("() => document.querySelector('#v-copias .ojo[role=alert]').textContent.includes('dentro de la carpeta que quieres proteger')")
    ok("no deja meter la copia en lo que se copia", True)
    p.evaluate("() => { elige.destino = 'Nube'; }")
    p.click("#v-copias >> text=Dónde dejarla")
    a.espera("() => !document.querySelector('#v-copias .ojo[role=alert]').textContent")
    ok("dice qué carpeta queda sin cifrar y cuál no", all(x in p.text_content("#v-copias .eleccion") for x in ("Cosas Se queda como está, sin cifrar.", "«Copia de Cosas», cifrada")), p.text_content("#v-copias .eleccion"))
    ok("la primera vez lo cifra todo", a.crea(codigo=True).startswith("5 ficheros cifrados y comprobados"), p.text_content("#v-copias"))
    codigo = p.evaluate("() => S.copy.code")
    hoja = a.imprime()
    ok("y se puede imprimir su hoja de recuperación", all(x in hoja for x in (CLAVE, codigo, "Copia de Cosas", "Argon2id, 256 MiB")), hoja)
    antes = a.nube()
    ok("un .enc por fichero y el índice, sin nombres a la vista", len(antes) == 6 and all(re.fullmatch(r"([0-9a-z]{16}|indice)\.enc", n) for n in antes), list(antes))
    ok("no toca lo demás", "otra.txt" in a.nube("Nube"))
    ok("si no hay nada nuevo, no hace nada", "No había nada nuevo" in a.actualiza())
    a.mete({"a.txt": "uno cambiado", "b.txt": "dos"})
    a.saca("Viaje/vacío.dat")
    ok("después, solo lo nuevo y lo cambiado", a.actualiza().startswith("2 ficheros cifrados y comprobados"), p.text_content("#v-copias .entrada"))
    luego = a.nube()
    ok("lo demás ni se reescribe", sum(1 for n in antes if n in luego and luego[n][1] == antes[n][1]) == 5, (list(antes), list(luego)))
    ok("lo borrado sigue en la copia y se avisa", len(luego) == 8 and "Un fichero ya solo está en la copia" in p.text_content("#v-copias"), len(luego))
    p.click("text=Quitarlo también de la copia")
    p.click("#ventana button:has-text('Borrarlo')")
    a.hecho()
    ok("y se quita si se pide", len(a.nube()) == 7 and "solo está en la copia" not in p.text_content("#v-copias"))
    p.fill("#busca", "FARO")
    p.click('[aria-label="Ver Faro ñ.txt"]')
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === 'un faro'")
    p.keyboard.press("Escape")
    p.fill("#busca", "")
    ok("se puede ver un fichero suelto", a.baja('[aria-label="Guardar b.txt"]') == ("b.txt", b"dos"))
    a.limpia()
    ok("al borrar todo no queda la clave", not p.evaluate("() => !!S.copy") and "Cosas" in p.text_content("#v-copias .lista"))

    a.abre("no es esta")
    ok("con otra clave no se abre, y la vuelve a pedir", "no es la clave" in p.text_content("#ventana") and not p.evaluate("() => !!S.copy"))
    p.keyboard.press("Escape")
    ok("con el código de recuperación sí", "5 ficheros" in a.abre(codigo.lower()))
    a.mete({"c.txt": "tres"})
    a.actualiza()
    a.limpia()
    a.abre(CLAVE)
    ok("lo añadido con el código se abre también con la clave", a.comprueba(), p.text_content("#v-copias"))
    # alguien cambia dos ficheros de sitio y borra otro
    a.haz("""const f = ['c.txt', 'b.txt', 'foto.jpg'].map((n) => S.copy.copy.files.get(n).file); const d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Nube')).getDirectoryHandle('Copia de Cosas');
      const lee = async (n) => (await (await d.getFileHandle(n)).getFile()).arrayBuffer(); const [x, y] = [await lee(f[0]), await lee(f[1])];
      await pon('Nube/Copia de Cosas/' + f[0], y); await pon('Nube/Copia de Cosas/' + f[1], x); await quita('Nube/Copia de Cosas/' + f[2]);""")
    a.pulsa("Comprobar que todo se abre")
    ok("detecta los cambiados de sitio y el que falta", p.locator("#v-copias .aviso li").count() == 3, p.text_content("#v-copias"))
    a.limpia()
    a.saca("indice.enc", carpeta="Nube/Copia de Cosas")
    ok("sin índice, lo rehace", "ficheros" in a.abre(CLAVE) and "Falta el índice" in p.text_content("#v-copias"), p.text_content("#voz"))
    a.actualiza()
    ok("y al actualizar queda entera otra vez", a.comprueba())
    a.pulsa("Recuperarlo todo")
    vuelta, original = a.nube("Vuelta"), a.nube("Cosas")
    original = {n: v for n, v in original.items() if n not in ("Thumbs.db", "medias.zip.crdownload")}
    ok("se recupera todo igual, con sus carpetas y dentro de la suya", {n: v[0::2] for n, v in vuelta.items()} == {"Cosas/" + n: v[0::2] for n, v in original.items()}, (list(vuelta), list(original)))
    a.pulsa("Recuperarlo todo")
    ok("sin mezclarse con lo que ya hubiera", len(a.nube("Vuelta/Cosas (2)")) == len(original))
    ok("en la lista hay una sola copia", p.evaluate("async () => (await rememberedCopies()).length") == 1)
    a.cierra()


def t_explorar(c, d):
    """Lo que hay en una copia: carpetas, miniaturas y buscador (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    cuenta = lambda: p.text_content(".explorador [role=status]")
    nombres = lambda: p.evaluate("() => [...document.querySelectorAll('.explorador .lista .nombre > span')].map((x) => x.textContent)")
    a.haz("""window.dibuja = async (ruta, color, w = 90, h = 60) => { const cv = new OffscreenCanvas(w, h), g = cv.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); await pon(ruta, await cv.convertToBlob({ type: 'image/png' })); };
      await dibuja('Cosas/Fotos/Playa/ola 1.png', '#ff0000'); await dibuja('Cosas/Fotos/Playa/ola 2.png', '#00ff00', 40, 200); await dibuja('Cosas/Fotos/monte.png', '#0000ff');""")
    a.mete({"nota.txt": "hola", "Fotos/Playa/sol.txt": "un sol", "Fotos/rota.jpg": "no soy una foto", "Fotos/movil.heic": "tampoco", "Papeles/contrato.pdf": "%PDF"})
    a.crea()
    ok("si hay bastantes fotos, sale en miniaturas y por carpetas", p.locator(".lista.mosaico").count() == 1 and nombres() == ["Fotos", "Papeles", "nota.txt"], nombres())
    ok("dice lo que hay", cuenta() == "2 carpetas y 1 fichero.", cuenta())
    p.click(".vistas button:has-text('Miniaturas')")
    p.click('.carpeta button:has-text("Fotos")')
    a.espera("() => document.querySelectorAll('.hueco canvas').length === 1 && !S.copy.thumbs.running")
    ok("lo que no se puede dibujar se queda con su dibujo", nombres() == ["Playa", "monte.png", "movil.heic", "rota.jpg"], nombres())
    p.click('.carpeta button:has-text("Playa")')
    a.espera("() => document.querySelectorAll('.hueco canvas').length === 2")
    pixel = lambda n: p.evaluate("(n) => { const c = document.querySelectorAll('.hueco canvas')[n]; const g = new OffscreenCanvas(320, 320).getContext('2d', { willReadFrequently: true }); g.drawImage(c, 0, 0); return [c.width, c.height, ...g.getImageData(160, 160, 1, 1).data].join(); }", n)
    ok("las miniaturas son las de cada foto, cuadradas", [pixel(0), pixel(1)] == ["320,320,255,0,0,255", "320,320,0,255,0,255"], [pixel(0), pixel(1)])
    p.click('.lista [aria-label="Ver ola 1.png"]')
    a.espera("() => document.querySelector('#visor img') && document.querySelector('#visor img').naturalWidth === 90")
    p.keyboard.press("ArrowRight")
    a.espera("() => document.querySelector('#visor img') && document.querySelector('#visor img').naturalWidth === 40")
    p.keyboard.press("Escape")
    ok("al tocar una se ve entera, y con las flechas la siguiente", True)
    p.click('.migas button:has-text("Fotos")')
    ok("al volver, el teclado sigue en la carpeta de la que se sale", "Playa" in p.evaluate("() => document.activeElement.textContent"))
    a.pulsa("Recuperar esta carpeta")
    ok("se recupera solo esa carpeta", sorted(a.nube("Vuelta")) == ["Cosas/Fotos/Playa/ola 1.png", "Cosas/Fotos/Playa/ola 2.png", "Cosas/Fotos/Playa/sol.txt", "Cosas/Fotos/monte.png", "Cosas/Fotos/movil.heic", "Cosas/Fotos/rota.jpg"], list(a.nube("Vuelta")))
    ok("y se sigue donde se estaba", p.text_content(".migas") == "CosasFotos", p.text_content(".migas"))
    # buscar
    p.fill("#busca", "PLÁYA ola")
    ok("busca en la carpeta y en las de dentro, sin mirar tildes ni mayúsculas", nombres() == ["ola 1.png", "ola 2.png"] and "2 ficheros encontrados" in cuenta() and "«Fotos»" in cuenta(), (nombres(), cuenta()))
    p.fill("#busca", "nota")
    ok("lo de fuera de la carpeta no sale", nombres() == [] and "No hay nada así en «Fotos»" in cuenta(), cuenta())
    p.click("text=Buscar en toda la copia")
    ok("salvo que se pida", nombres() == ["nota.txt"] and p.input_value("#busca") == "nota", nombres())
    p.click("text=Quitar los filtros")
    p.click(".tipos button:has-text('Fotos')")
    ok("por tipo, vengan de donde vengan", nombres() == ["monte.png", "movil.heic", "ola 1.png", "ola 2.png", "rota.jpg"], nombres())
    p.click(".tipos button:has-text('Todo')")
    a.haz("""const c = S.copy.copy, pone = (n, ...f) => { c.files.get(n).mtime = new Date(...f).getTime(); };
      pone('nota.txt', 2024, 11, 31, 23, 59); pone('Papeles/contrato.pdf', 2025, 0, 1); pone('Fotos/rota.jpg', 2025, 6, 14, 12); S.copy.explorer.refresh();""")
    p.select_option("#busca-fecha", "2025")
    ok("por año", nombres() == ["rota.jpg", "contrato.pdf"], nombres())
    p.select_option("#busca-mes", label="julio")
    ok("por mes, y solo salen los que hay", nombres() == ["rota.jpg"] and p.locator("#busca-mes option").count() == 3, nombres())
    p.select_option("#busca-fecha", "entre")
    p.fill("#busca-desde", "2024-12-31")
    p.fill("#busca-hasta", "2025-01-01")
    p.select_option("#busca-orden", "antiguos")
    ok("entre dos fechas, las dos incluidas, y por orden de fecha", nombres() == ["nota.txt", "contrato.pdf"] and p.evaluate("() => [...document.querySelectorAll('.corte')].map((x) => x.textContent).join()") == "Diciembre de 2024,Enero de 2025", nombres())
    p.click("text=Quitar los filtros")
    p.select_option("#busca-orden", "nombre")
    a.actualiza()  # con las fechas de verdad
    # eliminar
    p.click(".vistas button:has-text('Lista')")
    p.click('[aria-label="Eliminar nota.txt"]')
    a.espera("() => document.querySelector('#ventana').open")
    ok("al eliminar avisa de que se borra de los dos sitios", "también de tu carpeta «Cosas»" in p.text_content("#ventana") and "Eliminarlo de los dos sitios" in p.text_content("#ventana"), p.text_content("#ventana"))
    p.click("#ventana button:has-text('Dejarlo')")
    ok("y se puede dejar", "nota.txt" in a.nube("Cosas") and "nota.txt" in nombres())
    a.mete({"nota.txt": "cambiada sin copiar"})
    p.click('[aria-label="Eliminar nota.txt"]')
    a.espera("() => document.querySelector('#ventana').open")
    ok("avisa si ha cambiado desde la última copia", "Lo has cambiado desde la última copia" in p.text_content("#ventana"), p.text_content("#ventana"))
    enc = a.haz("return [S.copy.copy.files.get('nota.txt').file, ...S.copy.copy.old.filter((f) => f.path === 'nota.txt').map((f) => f.file)]")
    p.click("#ventana button:has-text('de los dos sitios')")
    a.espera("() => !S.copy.copy.files.has('nota.txt') && !document.querySelector('dialog[open]')")
    a.espera("() => document.querySelector('#voz').textContent.startsWith('Eliminado')")
    ok("se borra de los dos sitios, y nada más", "nota.txt" not in a.nube("Cosas") and len(a.nube("Cosas")) == 7 and not set(enc) & set(a.nube()) and "nota.txt" not in nombres(), (enc, list(a.nube())))
    ok("y no vuelve", "No había nada nuevo" in a.actualiza() and "nota.txt" not in nombres())
    p.click("text=Elegir varios")
    p.click('.carpeta .marca[aria-label="Elegir la carpeta Papeles"]')
    p.click('.carpeta button:has-text("Fotos")')
    p.click(".elige label:has-text('rota.jpg')")
    ok("se eligen varios, también de otras carpetas", p.text_content(".elegidos b").startswith("2 elegidos"), p.text_content(".elegidos"))
    a.haz("await quita('Vuelta/Cosas'); await quita('Cosas/Papeles');")
    p.click(".elegidos >> text=Recuperar")
    ok("si falta alguno en la carpeta, pregunta dónde los deja", "En «Cosas» falta uno de los 2" in a.ventana(), p.text_content("#ventana"))
    p.click("#ventana button:has-text('En otra carpeta')")
    a.hecho()
    ok("y se recuperan juntos", sorted(a.nube("Vuelta")) == ["Cosas/Fotos/rota.jpg", "Cosas/Papeles/contrato.pdf"] and not p.locator(".elegidos").is_visible(), list(a.nube("Vuelta")))
    p.click("text=Elegir varios")
    p.click("text=Elegir los 6")
    ok("o todos los que hay a la vista", p.text_content(".elegidos b").startswith("6 elegidos") and p.locator(".elige :checked").count() == 3, p.text_content(".elegidos"))
    p.click("text=Quitar estos")
    p.click(".elige label:has-text('movil.heic')")
    p.click(".elegidos >> text=Eliminar")
    p.click("#ventana button:has-text('de los dos sitios')")
    a.espera("() => !S.copy.copy.files.has('Fotos/movil.heic') && !document.querySelector('.elegidos b')")
    ok("y se eliminan", "Fotos/movil.heic" not in a.nube("Cosas"))
    p.click('.migas button >> nth=0')
    p.click('.carpeta button:has-text("Papeles")')
    p.click('[aria-label="Eliminar contrato.pdf"]')
    a.espera("() => document.querySelector('#ventana').open")
    ok("si en la carpeta ya no está, avisa de que es lo último que queda", "En tu carpeta ya no está" in p.text_content("#ventana"), p.text_content("#ventana"))
    p.click("#ventana button:has-text('Dejarlo')")
    p.click('.migas button >> nth=0')
    # recuperar donde no se debe
    p.evaluate("() => { elige.recuperar = 'Nube/Copia de Cosas'; }")
    a.recupera()
    a.espera("() => document.querySelector('#ventana').open")
    ok("no deja recuperar dentro de la copia cifrada", "es una copia cifrada" in p.text_content("#ventana") and p.locator("#ventana .b").count() == 1, p.text_content("#ventana"))
    p.click("#ventana .b")
    p.evaluate("() => { elige.recuperar = 'Nube'; }")
    a.recupera()
    a.espera("() => document.querySelector('#ventana').open")
    p.click("#ventana button:has-text('Elegir otra')")
    ok("y pregunta si la copia está dentro de la elegida", list(a.nube("Nube")) == ["Copia de Cosas/" + n for n in a.nube()], list(a.nube("Nube")))
    p.evaluate("() => { elige.recuperar = 'Vuelta'; }")
    # mientras se escribe, llega algo nuevo
    a.haz("await S.copy.copy.refresh(S.copy.motor);")
    p.fill("#busca", "o")
    p.evaluate("() => { document.querySelector('#busca').setSelectionRange(0, 1); S.copy.copy.files.set('otra ola.txt', { file: 'x.enc', size: 1, mtime: 1 }); repaintCopy(); }")
    ok("si llega algo nuevo, sale sin tocar lo que se escribe", "otra ola.txt" in nombres() and p.evaluate("() => document.activeElement.id + document.activeElement.selectionEnd") == "busca1", nombres())
    # miles
    p.evaluate("""() => { const f = S.copy.copy.files; f.clear(); for (let i = 0; i < 20000; i++) f.set('Año ' + (2000 + i % 20) + '/foto ' + i + '.jpg', { file: i + '.enc', size: 5, mtime: 1e12 + i * 6e7 }); S.copy.look.query = ''; S.copy.explorer = null; renderCopy(); }""")
    tarda = p.evaluate("() => { const t = performance.now(); const b = document.querySelector('#busca'); b.value = 'foto 1'; b.oninput(); return performance.now() - t; }")
    son = sum("1" in f"{2000 + i % 20}{i}" for i in range(20000))
    ok("con 20.000 ficheros responde enseguida", tarda < 1500 and f"{son:,} ficheros encontrados".replace(",", ".") in cuenta(), (tarda, son, cuenta()))
    antes = p.locator(".explorador .lista li").count()
    p.evaluate("() => { const l = document.querySelector('.explorador .lista'); l.scrollTop = l.scrollHeight; }")
    a.espera("(n) => document.querySelectorAll('.explorador .lista li').length > n", antes)
    ok("y al bajar van saliendo los demás", antes < 300, antes)
    p.evaluate("() => { window.minis = S.copy.thumbs; S.copy.watch = { note: 'Vigilando.' }; leaveAlone(); }")
    ok("al rato de no tocar nada se borran las miniaturas y los nombres", p.evaluate("() => S.copy.veiled && minis.closed && !minis.made.size && !document.querySelector('.explorador, .hueco')"), p.text_content("#v-copias"))
    a.limpia()
    ok("y al borrar todo no queda nada", p.evaluate("() => minis.closed && !minis.made.size && !document.querySelector('.hueco')"))
    a.cierra()


def t_movil(c, d):
    """Una copia en el móvil: su carpeta, aunque la nube tarde en darla, y guardada en el dispositivo (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    pc = Copias(c)
    pc.mete({"nota.txt": "hola", "lista.txt": "pan", "Viaje/playa.txt": "la playa", "Viaje/Sur/faro.txt": "un faro"})
    pc.haz("const cv = new OffscreenCanvas(600, 400); cv.getContext('2d').fillRect(0, 0, 600, 400); await pon('Cosas/Viaje/foto.png', await cv.convertToBlob({ type: 'image/png' }))")
    pc.crea()
    todo = lambda **x: {**{"nota.txt": "hola", "lista.txt": "pan", "Viaje/playa.txt": "la playa", "Viaje/Sur/faro.txt": "un faro"}, **x}
    textos = lambda: {k: v for k, v in a.todos().items() if not k.endswith(".png")}
    a = Movil(c)
    p = a.p
    a.sincroniza(pc)
    aviso = lambda: p.text_content("#ventana") if p.evaluate("() => document.querySelector('#ventana').open") else ""
    a.lista_copias()
    ok("explica los pasos del móvil y no ofrece hacer copias", "Usar esta carpeta" in p.text_content("#v-copias") and not p.locator("#clave-copia").count())
    p.click("#v-copias >> text=/^Elegir la carpeta$/")
    a.pide(CLAVE)
    a.lista()
    ok("abre la carpeta aunque la nube la dé a medias", textos() == todo(), textos())
    ok("y sin nada que la cambie", not p.locator("#v-copias >> text=/Actualizar la copia|Eliminar|Recuperar|Cambiar la clave/").count())
    p.click(".carpeta .abre")
    a.espera("() => !!document.querySelector('.explorador .hueco canvas') || document.querySelector('.lista.mosaico') === null")
    p.click(".cuenta .vistas button >> nth=0")
    a.espera("() => !!document.querySelector('.explorador .hueco canvas')")
    ok("con miniaturas, dentro de sus carpetas", "Sur" in p.text_content(".explorador .lista") and "foto.png" in p.text_content(".explorador .lista"))
    p.click(".carpeta .abre")
    p.click('.explorador [aria-label^="Ver faro"]')
    a.espera("() => !!document.querySelector('#visor pre')")
    sitios = []
    for _ in range(4):  # en el ordenador, la tecla Escape es lo que en Android el botón de atrás
        p.keyboard.press("Escape")
        time.sleep(0.2)
        sitios.append(p.evaluate("() => (S.copy ? S.copy.look.folder : 'cerrada') + (document.querySelector('#visor').open ? ' viendo' : '')"))
    ok("el botón de atrás cierra lo que se ve, sube de carpeta y, al final, cierra la copia", sitios == ["Viaje/Sur/", "Viaje/", "", "cerrada"], sitios)
    p.click("#v-copias >> text=/^Elegir la carpeta$/")
    a.pide(CLAVE)
    a.lista()

    # guardarla en el dispositivo
    p.click("#v-copias >> text=Guardar en este dispositivo")
    ok("antes de guardarla dice cuánto es", "5 ficheros" in a.ventana(), aviso())
    a.haz("nube.atasco = true")
    p.click("#ventana button:has-text('Guardarla')")
    a.espera("() => document.querySelector('#fase').textContent === 'Guardando en este dispositivo'")
    time.sleep(0.3)
    p.click("#cancelar")
    a.lista()
    ok("si la nube se atasca, se puede cancelar y seguir después", "Se quedó a medias" in p.text_content("#v-copias"))
    a.haz("nube.atasco = false; const f = S.copy.copy.files.get('nota.txt'); await pon('copias/' + C.hex(S.copy.copy.id) + '/' + f.file, '')")  # como si se hubiera cerrado a mitad de uno
    p.click("#v-copias >> text=Seguir guardando")
    a.lista()
    ok("y al seguir se guardan todos bien", textos() == todo() and a.haz("return S.copy.copy.kept.size") == 5, textos())
    dentro = lambda: a.haz("const o = []; for await (const d of (await carpeta('copias')).values()) o.push(Object.keys(await mira('copias/' + d.name)).sort()); return o")
    ok("guarda los .enc tal cual, el índice y una ficha", len(dentro()) == 1 and [n for n in dentro()[0] if n not in ("ficha.json",)] == sorted(pc.nube()), dentro())
    ficha = json.loads(a.haz("for await (const d of (await carpeta('copias')).values()) return (await fileAt(d, 'ficha.json')).text()"))
    ok("en la ficha no hay nombres de ficheros ni claves", sorted(ficha) == ["count", "name", "size", "updated", "when"] and ficha["count"] == 5, ficha)
    a.recarga()
    a.haz("await quita('Nube/Copia de Cosas'); nube.leidos.length = 0")
    ok("queda en la lista", "En este dispositivo" in a.lista_copias(), a.lista_copias())
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide("no es esta")
    a.espera("() => /no es la clave/.test(document.querySelector('#ventana').textContent)")
    a.pide(CLAVE)
    a.lista()
    ok("se abre solo con la clave, sin la carpeta", textos() == todo() and a.haz("return nube.leidos.length") == 0, textos())

    # ponerla al día con lo que haya cambiado en el ordenador
    pc.mete({"nota.txt": "hola otra vez", "nueva.txt": "nueva"})
    pc.saca("lista.txt")
    pc.actualiza()
    pc.p.click("#v-copias >> text=Quitarlo también de la copia")
    pc.p.click("#ventana button:has-text('Borrarlo')")
    pc.espera("() => document.querySelector('#voz').textContent === 'Hecho.'")
    a.sincroniza(pc)
    a.haz("nube.corte = true")
    p.click("#v-copias >> text=Poner al día")
    a.ventana()
    p.click("#ventana button:has-text('Elegir la carpeta')")
    a.espera("() => /comprueba que tienes conexión/.test(document.querySelector('#voz').textContent) && !S.task")
    ok("si no hay conexión, lo guardado se queda como estaba", len(dentro()[0]) == 5 + 2 and json.loads(a.haz("for await (const d of (await carpeta('copias')).values()) return (await fileAt(d, 'ficha.json')).text()"))["count"] == 5, dentro())
    a.haz("nube.corte = false; nube.leidos.length = 0")
    p.click("#v-copias >> text=Cerrar la copia")
    a.lista_copias()
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide(CLAVE)
    a.lista()
    ok("y se sigue abriendo", textos() == todo(), textos())
    p.click("#v-copias >> text=Poner al día")
    a.ventana()
    p.click("#ventana button:has-text('Elegir la carpeta')")
    a.espera("() => document.querySelector('#voz').textContent === 'Guardada en este dispositivo.' && !!S.copy && !S.task && !!S.copy.copy.kept")
    nuevo = todo(**{"nota.txt": "hola otra vez", "nueva.txt": "nueva"})
    del nuevo["lista.txt"]
    ok("al ponerla al día no pide otra vez la clave", textos() == nuevo, textos())
    ok("y trae solo lo que ha cambiado", len(set(a.haz("return nube.leidos"))) == 3, a.haz("return nube.leidos"))
    ok("lo que ya no está en la copia se quita también de aquí", len(dentro()[0]) == 5 + 2, dentro())

    # con otra clave
    pc.p.click("#v-copias >> text=Cambiar la clave")
    pc.p.fill("#nueva", CLAVE + "2")
    pc.p.fill("#nueva-2", CLAVE + "2")
    pc.p.click("#ventana button:has-text('Cambiar la clave')")
    pc.hecho()
    a.sincroniza(pc)
    p.click("#v-copias >> text=Poner al día")
    a.ventana()
    p.click("#ventana button:has-text('Elegir la carpeta')")
    a.espera("() => !!document.querySelector('#ventana[open] #pide-copia')")
    ok("si han cambiado la clave, lo dice", "clave de antes" in aviso(), aviso())
    a.pide(CLAVE + "2")
    a.espera("() => !!S.copy && !S.task && !!S.copy.copy.kept")
    a.recarga()
    a.lista_copias()
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide(CLAVE + "2")
    a.lista()
    ok("y lo guardado se abre con la nueva", textos() == nuevo, textos())
    p.click("#v-copias >> text=Quitar de este dispositivo")
    ok("antes de quitarla, pregunta", "sigue donde estaba" in a.ventana())
    p.click("#ventana button:has-text('Quitarla')")
    a.espera("() => !S.copy && !!document.querySelector('#v-copias .pasos')")
    ok("y no deja nada", dentro() == [] and "En este dispositivo" not in a.lista_copias(), dentro())

    # la carpeta, recordada
    a.haz("nube.vueltas = 0")
    p.click("#v-copias >> text=/^Elegir la carpeta$/")
    a.pide(CLAVE + "2")
    a.lista()
    a.recarga()
    ok("recuerda la carpeta", "En «Copia de Cosas»" in a.lista_copias(), a.lista_copias())
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide(CLAVE + "2")
    a.lista()
    ok("y la abre sin elegirla otra vez", textos() == nuevo, textos())
    a.haz("await quita('Nube/Copia de Cosas/' + S.copy.copy.files.get('nueva.txt').file)")
    p.click("#v-copias >> text=Cerrar la copia")
    a.lista_copias()
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide(CLAVE + "2")
    a.lista()
    p.click('.explorador [aria-label="Ver nueva.txt"]')
    a.espera("() => /no haya terminado de subirse/.test(document.querySelector('#visor').textContent)")
    ok("si falta un fichero, dice por qué puede ser", True)
    p.keyboard.press("Escape")
    p.click("#v-copias >> text=Cerrar la copia")
    a.lista_copias()
    p.click('#v-copias [aria-label="Quitar la copia de Cosas"]')
    a.espera("() => !document.querySelector('#v-copias .lista')")
    ok("se puede olvidar", True)

    # marcando los ficheros, por si la nube no deja elegir la carpeta
    fuera = os.path.join(d, "Copia de Cosas")
    pc.exporta(fuera)
    todos_ = [os.path.join(fuera, n) for n in os.listdir(fuera)]
    p.click("summary:has-text('No sale tu nube')")
    with p.expect_file_chooser() as elige:
        p.click("#v-copias >> text=/^Elegir los ficheros$/")
    elige.value.set_files(todos_)
    a.pide(CLAVE + "2")
    a.lista()
    ok("también marcando todos los ficheros", textos() == nuevo, textos())
    a.cierra()
    pc.cierra()

    # con los nombres a la vista, lo que cambia ocupa el sitio de lo de antes
    pc = Copias(c)
    pc.mete({"nota.txt": "hola", "Viaje/playa.txt": "la playa"})
    pc.crea(a_la_vista=True)
    a = Movil(c)
    p = a.p
    a.sincroniza(pc)
    a.lista_copias()
    p.click("#v-copias >> text=/^Elegir la carpeta$/")
    a.pide(CLAVE)
    a.lista()
    p.click("#v-copias >> text=Guardar en este dispositivo")
    a.ventana()
    p.click("#ventana button:has-text('Guardarla')")
    a.espera("() => !!S.copy && !S.task && !!S.copy.copy.kept")
    pc.mete({"nota.txt": "hola otra vez"})
    pc.actualiza()
    a.sincroniza(pc)
    a.haz("nube.corte = true")
    pon_al_dia = lambda: (p.click("#v-copias button:has-text('Poner al día')"), a.ventana(), p.click("#ventana button:has-text('Elegir la carpeta')"))
    pon_al_dia()
    a.espera("() => /comprueba que tienes conexión/.test(document.querySelector('#voz').textContent) && !S.task")
    p.click("#v-copias >> text=Cerrar la copia")
    ok("con los nombres a la vista, sin conexión tampoco se estropea", "como estaba el" in a.lista_copias(), a.lista_copias())
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide(CLAVE)
    a.lista()
    ok("y se abre lo que había", a.todos() == {"nota.txt": "hola", "Viaje/playa.txt": "la playa"}, a.todos())
    a.haz("nube.corte = false")
    pc.mete({"Viaje/playa.txt": "la playa, de noche"})
    pc.actualiza()
    a.sincroniza(pc)
    a.haz("nube.fallan.add('playa.txt.enc')")
    pon_al_dia()
    a.espera("() => /falta un fichero/.test(document.querySelector('#voz').textContent) && !S.task")
    p.click("#v-copias >> text=Cerrar la copia")
    a.lista_copias()
    p.click('#v-copias .lista >> text="Abrir"')
    a.pide(CLAVE)
    a.lista()
    ok("si solo llega una parte, de lo demás se queda lo que había", a.todos() == {"nota.txt": "hola otra vez", "Viaje/playa.txt": "la playa"} and "Uno es de antes" in p.text_content("#v-copias"), a.todos())
    a.haz("nube.fallan.clear()")
    pon_al_dia()
    a.espera("() => document.querySelector('#voz').textContent === 'Guardada en este dispositivo.' && !!S.copy && !S.task && !!S.copy.copy.kept")
    ok("y luego se pone al día", a.todos() == {"nota.txt": "hola otra vez", "Viaje/playa.txt": "la playa, de noche"} and "de antes" not in p.text_content("#v-copias"), a.todos())
    a.cierra()
    pc.cierra()


def t_miniaturas(c, d):
    """Las miniaturas de una copia que está en la nube, cuando la nube falla o se queda callada (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    pc = Copias(c)
    pc.haz("""for (let k = 0; k < 24; k++) { const cv = new OffscreenCanvas(400, 300), g = cv.getContext('2d'); g.fillStyle = `hsl(${k * 15} 70% 50%)`; g.fillRect(0, 0, 400, 300);
      await pon('Cosas/f' + String(k).padStart(2, '0') + '.jpg', await cv.convertToBlob({ type: 'image/jpeg' })); }""")
    pc.mete({"g.jpg": "esto no es una foto"})
    pc.crea()
    a = Movil(c)
    p = a.p
    a.sincroniza(pc)
    a.lista_copias()
    p.click("#v-copias >> text=/^Elegir la carpeta$/")
    a.ventana()
    enc = pc.haz("return Object.fromEntries([...S.copy.copy.files].map(([n, f]) => [n, f.file]))")
    a.haz("for (const n of a[0]) nube.fallan.add(n); for (const n of a[1]) nube.callan.add(n)", [enc["f01.jpg"], enc["f02.jpg"]], [enc["f03.jpg"], enc["f04.jpg"], enc["f05.jpg"]])
    a.pide(CLAVE)
    a.lista()
    con = lambda: a.haz("return $$('.explorador .hueco').filter((x) => $('canvas', x)).map((x) => x.file.name)")
    viene = lambda: a.haz("return $$('.explorador .hueco.viene').map((x) => x.file.name)")
    a.espera("() => $$('.explorador .hueco canvas').length >= 1")
    time.sleep(1)
    ok("las que no llegan se quedan esperando, con su marca", con() == ["f00.jpg"] and {"f01.jpg", "f02.jpg", "f03.jpg", "f04.jpg", "f05.jpg"} <= set(viene()), (con(), viene()))
    a.haz("nube.fallan.clear()")
    a.espera("() => $$('.explorador .hueco canvas').length >= 5", segundos=40)
    ok("la que falla se vuelve a pedir, y la que calla deja pasar a las demás", {"f00.jpg", "f01.jpg", "f02.jpg", "f06.jpg", "f07.jpg"} <= set(con()), con())
    a.haz("nube.callan.clear()")
    a.espera("() => ['f03.jpg', 'f04.jpg', 'f05.jpg'].every((n) => $$('.explorador .hueco').find((x) => x.file.name === n).querySelector('canvas'))", segundos=60)
    ok("y la que calla también se vuelve a pedir", True)
    a.haz("const l = $('.explorador .lista'); for (let y = 0; y <= l.scrollHeight; y += 200) { l.scrollTop = y; await new Promise((r) => setTimeout(r, 150)); }")
    a.espera("() => $$('.explorador .hueco canvas').length === 24")
    a.espera("() => !$('.explorador .hueco.viene')")
    ok("al bajar salen todas, y de la que no es una foto se queda el dibujo", sorted(con()) == ["f%02d.jpg" % k for k in range(24)], con())
    ok("cada una se descarga una vez, más las que se vuelven a pedir", a.haz("return [nube.leidos.filter((n) => n === a[0]).length, nube.leidos.filter((n) => n === a[1]).length, S.copy.thumbs.motors.length, S.copy.thumbs.doing.size]", enc["f09.jpg"], enc["g.jpg"]) == [1, 1, 3, 0], a.haz("return nube.leidos.length"))
    a.cierra()
    pc.cierra()


def t_copias_fiables(c, d):
    """Que la copia diga la verdad, y que no se pierda nada por el camino (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c, """(() => { const g = FileSystemFileHandle.prototype.getFile; window.fija = new Map(); window.ilegible = new Set();
      FileSystemFileHandle.prototype.getFile = async function () { if (ilegible.has(this.name)) throw new DOMException('', 'NotReadableError');
        const f = await g.call(this); return fija.has(this.name) ? new File([f], f.name, { type: f.type, lastModified: fija.get(this.name) }) : f; }; })()""")
    p = a.p
    titulo = lambda: p.text_content("#t-copias")
    todo = lambda: p.text_content("#v-copias")
    indice = lambda: a.haz("return [...new Uint8Array(await (await fileAt(await carpeta('Nube/Copia de Cosas'), 'indice.enc')).arrayBuffer())]")

    # cambia por dentro, con el mismo tamaño y la misma fecha
    a.haz("fija.set('a.txt', 1700000000000)")
    a.mete({"a.txt": "CASA", "b.txt": "dos", "Entrada/foto.txt": "una foto"})
    a.crea()
    a.pulsa("Comparar con tu carpeta")
    ok("comparar dice que todo es igual", "3 ficheros son iguales" in todo() and not p.locator("#v-copias .aviso").count(), todo()[:600])
    a.mete({"a.txt": "MESA"})
    a.actualiza()
    a.mete({"nuevo.txt": "n"})
    a.pulsa("Comparar con tu carpeta")
    ok("encuentra el que ha cambiado sin cambiar de tamaño ni de fecha", "Uno no es igual: a.txt" in todo() and "1 es nuevo" in todo(), todo()[:600])
    p.click("#v-copias button:has-text('Copiar los cambios')")
    a.hecho()
    ok("lo copia, y guarda el de antes", a.dentro() == {"ahora": {"a.txt": "MESA", "b.txt": "dos", "Entrada/foto.txt": "una foto", "nuevo.txt": "n"}, "antes": {"a.txt": ["CASA"]}}, a.dentro())
    a.pulsa("Comparar con tu carpeta")
    ok("y ya son iguales", "4 ficheros son iguales" in todo() and "no es igual" not in todo(), todo()[:600])

    # algo cambia mientras pregunta si se elimina
    for caso in ("cambia", "vuelve"):
        if caso == "vuelve":
            a.saca("b.txt")
        p.evaluate("() => { window.fin = removeFiles(S.copy, ['b.txt']); }")
        a.ventana()
        a.mete({"b.txt": "escrito con la pregunta abierta"})
        p.click("#ventana button.b:has-text('Eliminarlo')")
        ok(f"si un fichero {caso} mientras pregunta, no lo elimina", p.evaluate("async () => await fin") is False and a.nube("Cosas")["b.txt"][2] == "escrito con la pregunta abierta" and a.dentro()["ahora"]["b.txt"] == "dos" and "mientras preguntaba" in p.text_content("#voz"), p.text_content("#voz"))
        a.mete({"b.txt": "dos"})
    a.actualiza()
    p.evaluate("() => { window.fin = removeFiles(S.copy, ['b.txt']); }")
    a.ventana()
    p.click("#ventana button.b:has-text('Eliminarlo')")
    ok("si no cambia nada, sí", p.evaluate("async () => await fin") is True and "b.txt" not in a.nube("Cosas") and "b.txt" not in a.dentro()["ahora"])

    # falta en los dos sitios
    a.mete({"b.txt": "dos", "c.txt": "tres"})
    a.actualiza()
    enc = a.haz("return S.copy.copy.files.get('b.txt').file")
    a.saca("b.txt")
    a.saca(enc, carpeta="Nube/Copia de Cosas")
    a.actualiza()
    ok("si falta uno, lo dice el título", titulo() == "Falta un fichero en la copia", titulo())
    a.limpia()
    p.click("[data-vista=copias]")
    a.espera("() => !!document.querySelector('#v-copias .lista')")
    ok("y la lista de copias", "con avisos" in p.text_content("#v-copias .lista"), p.text_content("#v-copias .lista"))
    a.abre(CLAVE)
    ok("y al volver a abrirla", "Falta en la copia: b.txt" in todo(), todo()[:600])
    a.actualiza()
    p.click("text=Quitarlo de la lista")
    a.espera("() => !S.copy.copy.files.has('b.txt') && !/Falta/.test(document.querySelector('#v-copias').textContent)")
    a.actualiza()
    ok("cuando se resuelve, está al día", titulo() == "Copia al día", titulo())

    # no se deja leer
    a.haz("ilegible.add('c.txt')")
    p.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
    a.espera("() => /no se ha podido copiar/.test(document.querySelector('#vigila').textContent)")
    ok("vigilando, no dice que no hay nada pendiente si no ha podido leer uno", "pendiente" not in p.text_content("#vigila"), p.text_content("#vigila"))
    p.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
    a.actualiza()
    ok("con uno sin leer, hay avisos", titulo() == "Copia hecha, con avisos", titulo())
    a.limpia()
    a.abre(CLAVE)
    ok("y se acuerda", "quedó uno sin copiar: c.txt" in todo() and "se copió todo fue el" in todo(), todo()[:600])
    a.haz("ilegible.clear()")
    a.actualiza()
    ok("hasta que se copia", titulo() == "Copia al día" and "sin copiar" not in todo(), titulo())

    # la nube trae una copia antigua
    vieja = indice()
    a.haz("await wait(2200)")
    a.mete({"b.txt": "otra vez"})
    a.actualiza()
    buena = indice()
    p.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
    a.espera("() => /pendiente/.test(document.querySelector('#vigila').textContent)")
    a.limpia()
    a.haz("await pon('Nube/Copia de Cosas/indice.enc', new Uint8Array(a[0]))", vieja)
    a.mete({"d.txt": "cuatro"})
    a.abre(CLAVE, "Actualizar")
    time.sleep(6)
    ok("con una copia atrasada no escribe nada, ni aunque se vigile", indice() == vieja and "es antigua" in todo() and not p.evaluate("() => !!S.copy.watch") and not p.locator("#v-copias >> text=Actualizar la copia").count(), todo()[:500])
    ok("ni deja eliminar", p.evaluate("async () => await removeFiles(S.copy, ['a.txt'])") is False and "a.txt" in a.nube("Cosas"))
    ok("pero se puede ver", a.dentro()["ahora"]["a.txt"] == "MESA" and a.comprueba())
    a.pulsa("Volver a mirar")
    ok("si sigue igual, lo dice", "es antigua" in todo() and p.text_content("#voz") == "Sigue siendo la antigua.", p.text_content("#voz"))
    a.haz("await pon('Nube/Copia de Cosas/indice.enc', new Uint8Array(a[0]))", buena)
    a.pulsa("Volver a mirar")
    a.espera("() => S.copy.copy.files.has('d.txt') && !S.copy.watch.task", segundos=40)
    ok("y cuando llega la buena, sigue sola", "es antigua" not in todo() and a.dentro()["ahora"]["b.txt"] == "otra vez", a.dentro())
    a.limpia()

    # se pierde el índice: el de la vez anterior sabe qué se había movido
    a.mueve(("Entrada/foto.txt", "Viaje/foto.txt"))
    a.abre(CLAVE, "Actualizar")
    a.mete({"e.txt": "cinco"})
    a.actualiza()
    dentro = a.dentro()
    a.exporta(os.path.join(d, "copia"))
    a.limpia()
    a.haz("await quita('Nube/Copia de Cosas/indice.enc')")
    a.abre(CLAVE)
    ok("sin índice, usa el anterior y no escribe hasta que se le diga", a.dentro() == dentro and "de la vez anterior" in todo() and "indice.enc" not in a.nube(), (a.dentro(), dentro))
    a.actualiza()
    ok("y después queda bien", a.dentro() == dentro and "indice.enc" in a.nube() and a.comprueba())
    a.limpia()
    a.haz("await quita('Nube/Copia de Cosas/indice.enc'); await quita('Nube/Copia de Cosas/indice anterior.enc')")
    a.abre(CLAVE)
    ok("sin ninguno, avisa de que lo movido sale donde estaba", "salen como estaban" in todo() and "Entrada/foto.txt" in a.dentro()["ahora"], todo()[:500])
    a.actualiza()
    ok("y al actualizar lo vuelve a reconocer", a.dentro()["ahora"] == dentro["ahora"], a.dentro())
    p.click("#v-copias >> text=Cambiar la clave")
    p.fill("#nueva", CLAVE + " nueva")
    p.fill("#nueva-2", CLAVE + " nueva")
    p.click("#ventana .principal-b")
    a.hecho()
    ok("al cambiar la clave no queda un índice con la de antes", "indice anterior.enc" not in a.haz("return await mira('Nube/Copia de Cosas')"))

    # otro nombre para la carpeta de la copia
    a.limpia()
    a.mete({"x.txt": "equis"}, "Informes")
    p.evaluate("() => { elige.origen = 'Informes'; }")
    p.click("[data-vista=copias]")
    p.click("#v-copias >> text=Qué proteger")
    p.click("#v-copias >> text=Dónde dejarla")
    p.fill("#nombre-copia", "Trastero")
    p.click("#clave-copia")
    a.espera("() => /Dentro se creará «Trastero»/.test(document.querySelector('#v-copias').textContent)")
    p.fill("#clave-copia", CLAVE)
    p.fill("#clave-copia-2", CLAVE)
    p.click("#v-copias >> text=Hacer la copia")
    a.hecho()
    ok("la carpeta de la copia puede llamarse de otra forma", a.haz("return hasFolder(await carpeta('Nube'), 'Trastero')") and not a.haz("return hasFolder(await carpeta('Nube'), 'Copia de Informes')") and p.evaluate("() => S.copy.copy.name") == "Informes")
    a.cierra()

    # en la terminal
    copia, sale = os.path.join(d, "copia"), os.path.join(d, "sale")
    with open(os.path.join(copia, "indice anterior.enc"), "wb") as f, open(os.path.join(copia, "indice.enc"), "rb") as g:
        f.write(g.read())
    r = terminal("decrypt", copia, "-o", sale)
    ok("la terminal recupera lo movido en su sitio", r.returncode == 0 and os.path.isfile(os.path.join(sale, "Viaje", "foto.txt")), r.stderr.decode())
    with open(os.path.join(copia, "indice.enc"), "wb") as f:
        f.write(b"roto")
    r = terminal("decrypt", copia, "-o", os.path.join(d, "sale2"))
    ok("y con el índice roto, usa el anterior", os.path.isfile(os.path.join(d, "sale2", "Viaje", "foto.txt")) and "el de la vez anterior" in r.stderr.decode(), r.stderr.decode())


def t_copias_reservados(c, d):
    """Nombres que se pisan, versiones que se pierden y una carpeta que cambia con la copia abierta (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c, """(() => { const g = FileSystemFileHandle.prototype.getFile; window.fija = new Map();
      FileSystemFileHandle.prototype.getFile = async function () { const f = await g.call(this); return fija.has(this.name) ? new File([f], f.name, { type: f.type, lastModified: fija.get(this.name) }) : f; }; })()""")
    p = a.p
    titulo = lambda: p.text_content("#t-copias")
    todo = lambda: p.text_content("#v-copias")
    disco = lambda: set(a.haz("return await mira('Nube/Copia de Cosas')"))
    bytes_de = lambda n: a.haz("return [...new Uint8Array(await (await fileAt(await carpeta('Nube/Copia de Cosas'), a[0])).arrayBuffer())]", n)

    # ficheros que se llaman como los índices
    a.mete({"indice anterior": "datos", "indice": "más datos", "Indice Anterior": "con mayúsculas", "Sub/indice anterior": "dentro", "b.txt": "b"})
    a.crea(a_la_vista=True)
    a.actualiza()
    a.saca("indice anterior", "indice")
    a.actualiza()
    a.actualiza()
    a.mueve(("Sub/indice anterior", "indice anterior"))
    a.actualiza()
    ok("un fichero que se llama como un índice no lo pisa, ni al revés", a.dentro() == {"ahora": {"indice anterior": "dentro", "Sub/indice anterior": "dentro", "indice": "más datos", "Indice Anterior": "con mayúsculas", "b.txt": "b"}, "antes": {"indice anterior": ["datos"]}} and a.comprueba() and titulo() != "Falta un fichero en la copia", (a.dentro(), disco()))
    a.haz("""const k = S.copy.copy, m = new Motor(true); // como lo dejaban las versiones anteriores a la 2.7.1
      const f = k.files.get('Indice Anterior'); await pon('Nube/Copia de Cosas/indice anterior.enc', await fileAt(k.dest, f.file)); await eraseAt(k.dest, f.file); f.file = 'indice anterior.enc'; await k.saveIndex(m); m.close();""")
    copia = os.path.join(d, "ocupado")
    for n in disco():
        os.makedirs(os.path.dirname(os.path.join(copia, n)), exist_ok=True)
        with open(os.path.join(copia, n), "wb") as f:
            f.write(bytes(bytes_de(n)))
    r = terminal("decrypt", copia, "-o", os.path.join(d, "sale"))
    ok("la terminal lo recupera aunque ocupe ese sitio", r.returncode == 0 and "Indice Anterior" in os.listdir(os.path.join(d, "sale")), r.stderr.decode())
    a.saca("Indice Anterior")
    a.limpia()
    a.abre(CLAVE, "Actualizar")
    ok("en una copia de antes, le cambia el nombre sin perderlo", a.dentro()["ahora"]["Indice Anterior"] == "con mayúsculas" and "indice anterior.enc" in disco() and a.comprueba(), (a.dentro(), disco()))
    a.haz("""const k = S.copy.copy, m = new Motor(true); const f = k.files.get('Indice Anterior'); await eraseAt(k.dest, f.file); f.file = 'indice anterior.enc'; await k.saveIndex(m); m.close();""")
    a.actualiza()
    ok("y si la 2.7.0 ya había escrito encima, lo dice", titulo() == "Falta un fichero en la copia" and "Indice Anterior" in todo(), titulo())
    a.mete({"Indice Anterior": "con mayúsculas"})
    a.actualiza()
    ok("o lo vuelve a cifrar, si sigue en la carpeta", a.dentro()["ahora"]["Indice Anterior"] == "con mayúsculas" and titulo() == "Copia al día", titulo())

    # cambia por dentro, con la misma fecha, y se elimina
    a.haz("fija.set('c.txt', 1700000000000)")
    a.mete({"c.txt": "CASA"})
    a.actualiza()
    a.mete({"c.txt": "MESA"})
    p.evaluate("() => { window.fin = removeFiles(S.copy, ['c.txt']); }")
    a.ventana()
    p.click("#ventana button.b:has-text('Eliminarlo')")
    ok("no elimina un original que no es igual que su copia", p.evaluate("async () => await fin") is False and a.nube("Cosas")["c.txt"][2] == "MESA" and "no es igual" in p.text_content("#voz"), p.text_content("#voz"))
    a.actualiza()
    ok("y al actualizar se copia", a.dentro()["ahora"]["c.txt"] == "MESA" and a.dentro()["antes"]["c.txt"] == ["CASA"], a.dentro())
    p.evaluate("() => { window.fin = removeFiles(S.copy, ['c.txt']); }")
    a.ventana()
    p.click("#ventana button.b:has-text('Eliminarlo')")
    ok("entonces sí", p.evaluate("async () => await fin") is True and "c.txt" not in a.nube("Cosas"))

    # se pierde la última versión, pero queda una anterior
    a.mete({"e.txt": "vieja"})
    a.actualiza()
    a.mete({"e.txt": "la nueva, más larga"})
    a.actualiza()
    a.haz("await eraseAt(S.copy.copy.dest, S.copy.copy.files.get('e.txt').file)")
    a.saca("e.txt")
    a.actualiza()
    ok("avisa de que se ha perdido la última versión", titulo() == "Copia hecha, con avisos" and "Se ha perdido la última versión de: e.txt" in todo() and a.dentro()["ahora"]["e.txt"] == "vieja", todo()[:500])
    a.actualiza()
    a.limpia()
    a.abre(CLAVE)
    ok("y lo sigue diciendo al reabrirla", "Se ha perdido la última versión de: e.txt" in todo() and p.evaluate("async () => (await rememberedCopies())[0].issues") is True)
    p.click("text=Entendido, quitar el aviso")
    a.espera("() => !/Se ha perdido/.test(document.querySelector('#v-copias').textContent)")
    a.limpia()
    a.abre(CLAVE)
    ok("hasta que se quita", "Se ha perdido" not in todo())

    # muchos sin leer
    ok("si hay demasiados sin leer, no pierde la cuenta", a.haz("const k = S.copy.copy, m = new Motor(true); k.unread = Array.from({ length: 1001 }, (x, i) => 'f' + i); await k.saveIndex(m); await m.close(); k.stamp = 'otro'; const n = new Motor(true); await k.refresh(n); n.close(); return [k.unread.length, k.unreadCount]") == [1000, 1001])
    a.actualiza()

    # la carpeta cambia con la copia abierta
    viejo = bytes_de("indice.enc")
    a.haz("await wait(20)")
    a.mete({"f.txt": "efe"})
    a.actualiza()
    bueno = bytes_de("indice.enc")
    antes = a.dentro()
    a.haz("await pon('Nube/Copia de Cosas/indice.enc', new Uint8Array(a[0]))", viejo)
    a.mete({"g.txt": "ge"})
    a.pulsa("Actualizar la copia")
    ok("si llega un índice más antiguo con la copia abierta, no escribe", bytes_de("indice.enc") == viejo and "ha vuelto atrás" in todo() and titulo() == "Copia de Cosas" and a.dentro() == antes, todo()[:500])
    a.pulsa("Volver a mirar")
    ok("y lo sigue diciendo mientras no cambie", "ha vuelto atrás" in todo() and p.text_content("#voz") == "Sigue siendo la antigua.")
    a.haz("await pon('Nube/Copia de Cosas/indice.enc', new Uint8Array(a[0]))", bueno)
    a.pulsa("Volver a mirar")
    a.actualiza()
    ok("cuando vuelve la buena, sigue", a.dentro()["ahora"] == {**antes["ahora"], "g.txt": "ge"} and titulo() == "Copia al día", titulo())
    antes = a.dentro()
    p.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
    a.espera("() => /pendiente/.test(document.querySelector('#vigila').textContent)")
    a.haz("await quita('Nube/Copia de Cosas/indice.enc')")
    a.mete({"h.txt": "hache"})
    a.espera("() => S.copy.copy.held && !S.copy.watch", segundos=40)
    a.espera("() => /El índice ha desaparecido/.test(document.querySelector('#v-copias').textContent)")
    ok("si el índice desaparece, tampoco escribe, ni vigilando", "indice.enc" not in disco() and a.dentro() == antes)
    a.pulsa("Escribirlo otra vez")
    a.espera("() => S.copy.copy.files.has('h.txt') && !S.task")
    ok("hasta que se le dice", a.dentro()["ahora"] == {**antes["ahora"], "h.txt": "hache"} and "indice.enc" in disco() and p.evaluate("() => !!S.copy.watch"), a.dentro())
    p.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
    a.haz("await pon('Nube/Copia de Cosas/indice.enc', new Uint8Array(a[0]))", viejo)
    a.pulsa("Actualizar la copia")
    a.pulsa("Seguir con la de la carpeta")
    ok("y se puede seguir con la antigua sin perder nada", {"f.txt", "g.txt", "h.txt"} <= set(a.dentro()["ahora"]) and titulo() == "Copia al día" and a.comprueba(), a.dentro())

    # el índice se pierde justo después de mover
    a.mueve(("b.txt", "Otra/b.txt"))
    a.actualiza()
    a.limpia()
    a.haz("await quita('Nube/Copia de Cosas/indice.enc')")
    a.abre(CLAVE)
    ok("sin el índice recién cambiado, dice de cuándo es el que usa", "b.txt" in a.dentro()["ahora"] and "de la vez anterior, del " in todo(), todo()[:500])
    a.actualiza()
    ok("y al actualizar, lo movido vuelve a su sitio", "Otra/b.txt" in a.dentro()["ahora"] and "b.txt" not in a.dentro()["ahora"], a.dentro())
    a.cierra()

    # un cambio con la misma fecha llega también a lo guardado en el móvil
    for vista in (True, False):
        otro = c.browser.new_context(locale="es-ES")
        pc = Copias(otro, """(() => { const g = FileSystemFileHandle.prototype.getFile; FileSystemFileHandle.prototype.getFile = async function () { const f = await g.call(this); return this.name === 'a.txt' ? new File([f], f.name, { lastModified: 1700000000000 }) : f; }; })()""")
        pc.mete({"a.txt": "CASA", "b.txt": "x"})
        pc.crea(a_la_vista=vista)
        m = Movil(otro)
        m.sincroniza(pc)
        m.lista_copias()
        m.p.click("#v-copias >> text=/^Elegir la carpeta$/")
        m.pide(CLAVE)
        m.lista()
        m.p.click("#v-copias >> text=Guardar en este dispositivo")
        m.ventana()
        m.p.click("#ventana button:has-text('Guardarla')")
        m.espera("() => !!S.copy && !S.task && !!S.copy.copy.kept")
        pc.mete({"a.txt": "MESA"})
        pc.pulsa("Comparar con tu carpeta")
        pc.p.click("#v-copias button:has-text('Copiar los cambios')")
        pc.hecho()
        m.sincroniza(pc)
        m.haz("$('#voz').textContent = ''")  # lo mismo que va a decir ya lo dijo al guardarla
        m.p.click("#v-copias button:has-text('Poner al día')")
        m.ventana()
        m.p.click("#ventana button:has-text('Elegir la carpeta')")
        m.espera("() => document.querySelector('#voz').textContent === 'Guardada en este dispositivo.' && !S.task")
        m.p.click("#v-copias >> text=Cerrar la copia")
        m.lista_copias()
        m.p.click('#v-copias .lista >> text="Abrir"')
        m.pide(CLAVE)
        m.lista()
        ok("el móvil se entera de un cambio con la misma fecha, con los nombres " + ("a la vista" if vista else "ocultos"), m.todos() == {"a.txt": "MESA", "b.txt": "x"}, m.todos())
        m.cierra()
        pc.cierra()
        otro.close()


def t_copias_movidos(c, d):
    """Lo que cambia de sitio o de nombre en la carpeta original (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.mete({f"Fotos/f{i}.txt": f"foto número {i}" for i in range(12)})
    a.mete({"nota.txt": "una nota", "cuentas.txt": "de enero"})
    a.crea()
    antes = a.nube()
    a.mueve(*((f"Fotos/f{i}.txt", f"Álbum/2026/f{i}.txt") for i in range(12)), ("nota.txt", "nota buena.txt"))
    dice = a.actualiza()
    luego = a.nube()
    ok("lo que cambia de sitio no se vuelve a cifrar", dice == "13 ficheros han cambiado de sitio o de nombre, y en la copia también, sin volver a cifrarlos. 1 ya estaba.", dice)
    ok("ni se guarda dos veces", set(antes) == set(luego) and all(antes[n] == luego[n] for n in antes if n != "indice.enc") and "solo están en la copia" not in p.text_content("#v-copias"), (len(antes), len(luego)))
    ok("en la copia está en su sitio nuevo, y se abre", a.comprueba() and a.dentro()["ahora"] == {**{f"Álbum/2026/f{i}.txt": f"foto número {i}" for i in range(12)}, "nota buena.txt": "una nota", "cuentas.txt": "de enero"})
    i = a.indice()
    ok("el índice apunta la ruta que lleva dentro, y avisa a las versiones anteriores", i["v"] == 2 and ["nota buena.txt", "nota.txt"] in [[f[0], f[5]] for f in i["files"] if len(f) > 5], i["files"])
    a.mete({"nota buena.txt": "una nota cambiada"})
    a.actualiza()
    a.mueve(("nota buena.txt", "Papeles/nota.txt"))
    a.actualiza()
    dentro = a.dentro()
    ok("sus versiones anteriores van con él", dentro["antes"] == {"Papeles/nota.txt": ["una nota"]} and dentro["ahora"]["Papeles/nota.txt"] == "una nota cambiada", dentro)
    # con la otra implementación
    copia = os.path.join(d, "movida")
    a.exporta(copia)
    r = terminal("decrypt", copia, "-o", os.path.join(d, "sale"))
    sale = {os.path.relpath(os.path.join(x, n), os.path.join(d, "sale")).replace(os.sep, "/"): open(os.path.join(x, n), encoding="utf-8").read() for x, _, l in os.walk(os.path.join(d, "sale")) for n in l}
    ok("cipher.py lo deja todo en su sitio nuevo", r.returncode == 0 and {n: t for n, t in sale.items() if "anteriores" not in n} == dentro["ahora"] and [t for n, t in sale.items() if n.startswith("Versiones anteriores/Papeles/nota (")] == ["una nota"], (r.stderr.decode()[-300:], list(sale)))
    # vuelve a donde estaba, y otro ocupa su sitio
    a.mueve(*((f"Álbum/2026/f{i}.txt", f"Fotos/f{i}.txt") for i in range(12)))
    a.actualiza()
    ok("si vuelve a donde estaba, queda como al principio", [f for f in a.indice()["files"] if f[0].startswith("Fotos/") and len(f) > 4] == [], a.indice()["files"])
    a.mueve(("cuentas.txt", "cuentas de enero.txt"))
    a.mete({"cuentas.txt": "de febrero"})
    a.actualiza()
    dentro = a.dentro()["ahora"]
    ok("si otro ocupa su sitio, se guardan los dos", (dentro["cuentas.txt"], dentro.get("cuentas de enero.txt")) == ("de febrero", "de enero"), dentro)
    # parecidos que no son el mismo
    p.evaluate("""() => { const g = FileSystemFileHandle.prototype.getFile; FileSystemFileHandle.prototype.getFile = async function () { const f = await g.call(this); return /^igual/.test(this.name) ? new File([f], f.name, { lastModified: 1e12 }) : f; }; }""")
    a.mete({"igual 1.bin": "aaaa", "igual 2.bin": "bbbb", "igual 3.txt": ""})
    a.actualiza()
    a.saca("igual 1.bin", "igual 2.bin", "igual 3.txt")
    a.mete({"igual A.bin": "cccc", "igual B.bin": "bbbb", "igual C.txt": ""})
    dice = a.actualiza()
    dentro = a.dentro()["ahora"]
    ok("con el mismo tamaño y la misma fecha, decide el contenido", dice.startswith("2 ficheros cifrados") and "1 fichero ha cambiado de sitio" in dice and [dentro.get(f"igual {x}") for x in ("A.bin", "B.bin", "1.bin", "2.bin")] == ["cccc", "bbbb", "aaaa", None], (dice, dentro))
    ok("y dos vacíos no se confunden", "igual 3.txt" in dentro and "igual C.txt" in dentro, list(dentro))
    # si se pierde el índice, no se pierde nada más
    a.mueve(("Fotos/f0.txt", "f0 en otro sitio.txt"))
    a.actualiza()
    todo = a.dentro()
    a.limpia()
    a.saca("indice.enc", carpeta="Nube/Copia de Cosas")
    a.abre(CLAVE)
    dentro = a.dentro()
    son = lambda x: sorted([*x["ahora"].values(), *(t for l in x["antes"].values() for t in l)])
    ok("sin índice no falta nada, con el nombre que tenía al cifrarlo", "Fotos/f0.txt" in dentro["ahora"] and son(dentro) == son(todo), (dentro, todo))
    a.cierra()

    # con los nombres a la vista, el .enc cambia de sitio con el fichero
    a = Copias(c)
    p = a.p
    a.mete({"Viaje/uno.txt": "1", "Viaje/dos.txt": "2", "tres.txt": "3"})
    a.crea(a_la_vista=True)
    a.mueve(("Viaje/uno.txt", "Roma/uno.txt"), ("Viaje/dos.txt", "Roma/2.txt"))
    a.actualiza()
    ok("con los nombres a la vista, se mueve también en la copia", sorted(a.nube()) == ["Roma/2.txt.enc", "Roma/uno.txt.enc", "indice.enc", "tres.txt.enc"] and a.comprueba(), sorted(a.nube()))
    ok("y no deja carpetas vacías", a.haz("return await hasFolder(S.copy.copy.dest, 'Viaje')") is False)
    # se corta después de mover el .enc y antes de guardar el índice
    a.limpia()
    a.mueve(("Roma/uno.txt", "París/uno.txt"))
    a.haz("await mueve('Nube/Copia de Cosas/Roma/uno.txt.enc', 'Nube/Copia de Cosas/París/uno.txt.enc')")
    a.abre(CLAVE)
    a.actualiza()
    ok("si se corta a medias, la siguiente vez lo encuentra", a.dentro()["ahora"] == {"París/uno.txt": "1", "Roma/2.txt": "2", "tres.txt": "3"} and len(a.nube()) == 4 and "Falta en la copia" not in p.text_content("#v-copias"), a.dentro())
    a.cierra()


def t_recuperar(c, d):
    """Volver a poner en su sitio lo que se ha borrado de la carpeta original (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.mete({"Viaje/playa.txt": "la playa", "Viaje/monte.txt": "el monte", "nota.txt": "nota"})
    a.crea()
    a.saca("Viaje")
    a.actualiza()
    ok("pregunta dónde", "Ya no están en «Cosas»" in a.recupera("Recuperarlos", "En su sitio"))
    a.hecho()
    ok("vuelven a su sitio", {n: v[2] for n, v in a.nube("Cosas").items()} == {"Viaje/playa.txt": "la playa", "Viaje/monte.txt": "el monte", "nota.txt": "nota"} and "solo está" not in p.text_content("#v-copias"), a.nube("Cosas"))
    antes = set(a.nube())
    ok("y no se vuelven a cifrar", "No había nada nuevo" in a.actualiza() and set(a.nube()) == antes)
    a.saca("Viaje/playa.txt")
    a.mete({"nota.txt": "nota cambiada y sin copiar"})
    ok("si solo falta uno, lo dice", "falta uno de los 3" in a.recupera(donde="En su sitio"))
    a.hecho()
    ok("y lo que hay no se toca", {n: v[2] for n, v in a.nube("Cosas").items()} == {"Viaje/playa.txt": "la playa", "Viaje/monte.txt": "el monte", "nota.txt": "nota cambiada y sin copiar"}, a.nube("Cosas"))
    ok("si no falta ninguno, va directo a elegir carpeta", a.pulsa("Recuperarlo todo") is not None and len(a.nube("Vuelta")) == 3, a.nube("Vuelta"))
    p.evaluate("() => { elige.recuperar = 'Cosas'; }")
    a.pulsa("Recuperarlo todo")
    ok("y si se elige la original, no la llena de repetidos", len(a.nube("Cosas")) == 3 and "No faltaba ninguno" in p.text_content("#voz"), (list(a.nube("Cosas")), p.text_content("#voz")))
    p.evaluate("() => { elige.recuperar = 'Cosas/Viaje'; }")
    p.click("#v-copias >> text=Recuperarlo todo")
    ok("avisa si se elige una de dentro", "se volverá a copiar" in a.ventana(), p.text_content("#ventana"))
    p.click("#ventana button:has-text('Elegir otra')")
    a.cierra()


def t_copias_versiones(c, d):
    """De la copia no se pierde nada: los ficheros que cambian, o los que se llaman igual que otro (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.mete({"factura.pdf": "la de enero", "fija.txt": "no cambia"})
    a.crea()
    fija = {n: v for n, v in a.nube().items() if n == a.haz("return S.copy.copy.files.get('fija.txt').file")}
    a.saca("factura.pdf", "fija.txt")
    a.actualiza()
    ok("con la carpeta vacía no ofrece borrar la copia", "Tu carpeta está vacía" in p.text_content("#v-copias") and "también de la copia" not in p.text_content("#v-copias"), p.text_content("#v-copias"))
    a.mete({"fija.txt": "no cambia"})
    a.actualiza()
    a.mete({"factura.pdf": "la de febrero"})
    ok("llega otro con el mismo nombre", "se guarda también cómo estaba antes" in a.actualiza(), p.text_content("#v-copias .entrada"))
    x = a.dentro()
    ok("y se conservan los dos", x["ahora"]["factura.pdf"] == "la de febrero" and x["antes"] == {"factura.pdf": ["la de enero"]}, x)
    p.click('[aria-label="Versiones anteriores de factura.pdf"]')
    nombre, datos = a.baja("#ventana [aria-label^='Guardar']")
    ok("la anterior se puede sacar, con su fecha en el nombre", datos == b"la de enero" and re.fullmatch(r"factura \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.pdf", nombre), nombre)
    a.mete({"factura.pdf": "la de marzo!!"})  # ocupa lo mismo que la de febrero
    a.actualiza()
    ok("también si ocupa lo mismo", a.dentro()["antes"] == {"factura.pdf": ["la de enero", "la de febrero"]}, a.dentro())
    a.mete({"fija.txt": "no cambia"})  # otra fecha, el mismo contenido
    ok("si solo cambia la fecha, no se vuelve a cifrar", "No había nada nuevo" in a.actualiza() and {n: a.nube()[n] for n in fija} == fija, p.text_content("#v-copias .entrada"))
    ok("ni la siguiente vez se vuelve a mirar", "No había nada nuevo" in a.actualiza() and a.haz("return !!S.copy.copy.files.get('fija.txt').seen"))
    a.limpia()
    a.saca("indice.enc", carpeta="Nube/Copia de Cosas")
    a.abre(CLAVE)
    x = a.dentro()
    ok("sin el índice se sabe cuál es la última", x["ahora"]["factura.pdf"] == "la de marzo!!" and sorted(x["antes"]["factura.pdf"]) == ["la de enero", "la de febrero"], x)
    # se corta después de cifrar y antes de guardar el índice
    a.actualiza()
    a.mete({"factura.pdf": "la de abril", "nueva.txt": "nueva"})
    a.haz("""const c = S.copy.copy, guarda = c.saveIndex; c.saveIndex = async () => { throw new Error('se ha ido la luz'); };
      const t = new Task({ start() {}, phase() {} }); try { await c.update(t); } catch (e) { /* esperado */ } for (const m of t.motors) m.close(); c.saveIndex = guarda;""")
    a.limpia()
    ok("tras un corte, sigue sin repetir nada", "No había nada nuevo" in a.abre(CLAVE, "Actualizar"), p.text_content("#v-copias .entrada"))
    x = a.dentro()
    ok("y la última es la última", x["ahora"] == {"factura.pdf": "la de abril", "fija.txt": "no cambia", "nueva.txt": "nueva"} and len(x["antes"]["factura.pdf"]) == 3, x)
    p.click("text=Borrarlas todas")
    p.click("#ventana button:has-text('Borrarlas')")
    a.hecho()
    ok("se borran si se pide, y solo ellas", len(a.nube()) == 4 and a.comprueba() and a.dentro()["antes"] == {}, list(a.nube()))
    a.limpia()

    # con los nombres a la vista
    p.evaluate("() => { elige.origen = 'Vistas'; }")
    a.mete({"Viaje/foto.jpg": "primera", "indice": "me llamo como el índice", "indice (2)": "y yo casi", "Hola.txt": "mayúscula", "hola.txt": "minúscula"}, "Vistas")
    a.crea(a_la_vista=True)
    dentro = lambda: a.nube("Nube/Copia de Vistas")
    ok("con los nombres a la vista, ninguno pisa a otro, tampoco en Windows", len({n.lower() for n in dentro()}) == 6 and {"Viaje/foto.jpg.enc", "indice.enc"} < set(dentro()), list(dentro()))
    ok("y todos se abren", a.comprueba() and a.dentro()["ahora"] == {"Viaje/foto.jpg": "primera", "indice": "me llamo como el índice", "indice (2)": "y yo casi", "Hola.txt": "mayúscula", "hola.txt": "minúscula"}, a.dentro())
    a.mete({"Viaje/foto.jpg": "segunda, distinta"}, "Vistas")
    a.actualiza()
    ok("el nombre de siempre es el de la última versión", a.haz("return S.copy.copy.files.get('Viaje/foto.jpg').file") == "Viaje/foto.jpg.enc" and a.dentro()["ahora"]["Viaje/foto.jpg"] == "segunda, distinta")
    ok("y la anterior va a su carpeta", any(re.fullmatch(r"Versiones anteriores/Viaje/foto \([-\d]+ [\d.]+\)\.jpg\.enc", n) for n in dentro()) and a.dentro()["antes"] == {"Viaje/foto.jpg": ["primera"]}, list(dentro()))
    # un nombre que con «.enc» detrás no cabe en el disco, y un tropiezo al escribir
    largo = "z" * 246 + ".txt"
    a.mete({largo: "1"}, "Vistas")
    a.actualiza()
    a.mete({largo: "22"}, "Vistas")
    a.haz("""window.tropiezo = 1; const c = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = function (o) { if (tropiezo && this.name.startsWith('zz')) { tropiezo = 0; return Promise.reject(new DOMException('en uso', 'NoModificationAllowedError')); } return c.call(this, o); };""")
    a.actualiza()
    x = a.dentro()
    ok("un nombre larguísimo no se atasca", x["ahora"][largo] == "22" and x["antes"][largo] == ["1"] and all(len(n.split("/")[-1]) <= 244 for n in dentro()) and a.haz("return S.copy.copy.files.get(a[0]).file", largo) == "z" * 236 + ".txt.enc", (list(dentro()), p.text_content("#v-copias .entrada")))
    # un navegador que no sabe mover ficheros
    a.haz("FileSystemFileHandle.prototype.move = undefined;")
    a.mete({"Viaje/foto.jpg": "tercera"}, "Vistas")
    a.actualiza()
    ok("aunque el navegador no sepa mover ficheros", a.dentro()["ahora"]["Viaje/foto.jpg"] == "tercera" and sorted(a.dentro()["antes"]["Viaje/foto.jpg"]) == ["primera", "segunda, distinta"], a.dentro())
    a.limpia()
    a.saca("indice.enc", carpeta="Nube/Copia de Vistas")
    p.evaluate("() => { elige.destino = 'Nube/Copia de Vistas'; }")
    p.click("[data-vista=copias]")
    p.click("text=Abrir una copia")
    p.fill("#pide-copia", CLAVE)
    p.keyboard.press("Enter")
    a.hecho()
    x = a.dentro()
    ok("y se rehace el índice igual", x["ahora"]["Viaje/foto.jpg"] == "tercera" and len(x["antes"]["Viaje/foto.jpg"]) == 2 and not p.evaluate("() => S.copy.copy.hidden"), x)
    a.cierra()


def t_copias_clave(c, d):
    """Cambiar la clave de una copia, también si se corta (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.mete({f"f{i}.txt": f"fichero {i}" for i in range(8)})
    a.crea(codigo=True)
    viejo = p.evaluate("() => S.copy.code")
    a.mete({"f0.txt": "cambiado"})
    a.actualiza()
    nueva = "Otra bien distinta, 99 búhos"

    def cambia(codigo=False):
        p.click("#v-copias >> text=Cambiar la clave")
        aviso = p.text_content("#ventana")
        p.fill("#nueva", nueva)
        p.fill("#nueva-2", nueva)
        if codigo:
            p.click("#ventana label:has-text('código de recuperación')")
        p.click("#ventana .principal-b")
        if codigo:
            p.click("text=Ya lo tengo")
        return aviso

    otra = App(c, p.url)
    otra.p.click("[data-vista=copias]")
    otra.p.click('#v-copias .lista >> text="Abrir"')
    otra.p.fill("#pide-copia", CLAVE)
    otra.p.keyboard.press("Enter")
    otra.espera("() => !!S.copy && !S.task && !document.querySelector('#v-copias').hidden")
    aviso = cambia(codigo=True)
    ok("avisa de lo que va a hacer", "9 ficheros" in aviso and "ni tampoco su código de recuperación" in aviso, aviso)
    a.hecho()
    ok("la cambia y la enseña para guardarla", p.text_content("#t-copias") == "Clave cambiada" and "Guarda la clave" in p.text_content("#v-copias"), p.text_content("#v-copias"))
    q = otra.p
    q.click(".vistas button:has-text('Lista')")
    q.click('[aria-label="Eliminar f7.txt"]')
    q.click("#ventana button:has-text('de los dos sitios')")
    otra.espera("() => document.querySelector('#voz').textContent.includes('se ha cambiado desde otro sitio')")
    ok("otra pestaña que la tuviera abierta no toca nada", "f7.txt" in a.nube("Cosas") and "f7.txt" in a.dentro()["ahora"])
    otra.p.close(run_before_unload=False)
    codigo = p.evaluate("() => S.copy.code")
    ok("todo se abre con ella, también lo de antes", a.comprueba() and a.dentro()["antes"] == {"f0.txt": ["fichero 0"]})
    a.limpia()
    a.abre(CLAVE)
    ok("la antigua ya no vale", "no es la clave" in p.text_content("#ventana"))
    p.keyboard.press("Escape")
    a.abre(viejo)
    ok("ni el código antiguo", "no es la clave" in p.text_content("#ventana"))
    p.keyboard.press("Escape")
    ok("el código nuevo, sí", "8 ficheros" in a.abre(codigo))
    # cada .enc, suelto y con la otra implementación
    copia = os.path.join(d, "copia")
    a.exporta(copia)
    r = terminal("verify", copia, clave=nueva)
    ok("cipher.py los abre todos con la nueva", r.returncode == 0, r.stderr.decode()[-300:])
    ok("y ninguno con la antigua", terminal("verify", copia, clave=CLAVE).returncode == 1)

    # se corta a la mitad
    nueva = "Y ahora una tercera, 7 lunas"
    a.haz("""window.lento = 0; const g = FileSink.prototype.finish; FileSink.prototype.finish = async function () { if (++lento === 5) S.task.cancel(); return g.call(this); };""")
    cambia()
    a.hecho()
    ok("si se cancela a medias, lo dice", "se quedó a medias" in p.text_content("#v-copias"), p.text_content("#v-copias"))
    a.limpia()
    a.abre(nueva)
    ok("se abre con la nueva y no falta nada", a.dentro()["ahora"]["f7.txt"] == "fichero 7" and a.haz("return S.copy.copy.before.length") > 0)
    a.pulsa("Terminarlo ahora")
    ok("y se termina", a.haz("return S.copy.copy.before.length") == 0 and a.comprueba() and "a medias" not in p.text_content("#v-copias"))
    a.limpia()
    ok("sin rastro de la anterior", "8 ficheros" in a.abre(nueva) and a.haz("const o = []; for (const n of await S.copy.copy.names()) o.push((await C.inspect(await fileAt(S.copy.copy.dest, n))).kdfs.map((k) => C.hex(k.salt)).join()); return new Set(o).size") == 1)
    a.cierra()


def t_copias_tropiezos(c, d):
    """Carpetas que no se dejan leer, la nube a medias, otra pestaña… (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.mete({"bien.txt": "a", "Prohibida/dentro.txt": "b", "Otra/c.txt": "c"})
    a.crea()
    a.haz("""window.veta = 'Prohibida'; const v = FileSystemDirectoryHandle.prototype.values;
      FileSystemDirectoryHandle.prototype.values = function () { if (this.name === veta) throw new DOMException('no', 'NotAllowedError'); return v.call(this); };""")
    a.mete({"nuevo.txt": "n", "Otra/d.txt": "d"})
    ok("una carpeta que no se deja leer no impide copiar lo demás", a.actualiza().startswith("2 ficheros cifrados") and "Prohibida/" in p.text_content("#v-copias .aviso"), p.text_content("#v-copias"))
    ok("y no se da por borrado lo que hay en ella", "solo está en la copia" not in p.text_content("#v-copias"))
    p.evaluate("() => { veta = '?'; }")
    # el programa de la nube tiene cogido el fichero un momento
    a.haz("""window.tropiezos = 9; const c = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = function (o) { if (!this.name.startsWith('indice') && tropiezos++ < 2) return Promise.reject(new DOMException('en uso', 'NoModificationAllowedError')); return c.call(this, o); };""")
    a.mete({"terco.txt": "t"})
    p.evaluate("() => { tropiezos = 0; }")
    ok("si un fichero está cogido, insiste", a.actualiza().startswith("1 fichero cifrado") and not p.locator("#v-copias .aviso").count(), p.text_content("#v-copias"))
    # alguien borra de la nube algo que ya no está en la carpeta
    a.saca("bien.txt")
    a.actualiza()
    a.haz("await quita('Nube/Copia de Cosas/' + S.copy.copy.files.get('bien.txt').file)")
    a.actualiza()
    ok("avisa de lo que falta en la copia y no se puede reponer", "Falta en la copia: bien.txt" in p.text_content("#v-copias"), p.text_content("#v-copias"))
    a.pulsa("Quitarlo de la lista")
    ok("y se puede quitar de la lista", "bien.txt" not in p.text_content("#v-copias") and a.comprueba())
    # otra pestaña la pone al día mientras esta la tiene abierta
    a.actualiza()
    a.haz("""const t = new Task({ start() {}, phase() {} }); const otra = await FolderCopy.load(S.copy.copy.dest, a[0], t); otra.source = S.copy.copy.source;
      await pon('Cosas/desde-otra.txt', 'x'); await otra.update(t); for (const m of t.motors) m.close();""", CLAVE)
    ok("no pisa lo que haya hecho otra pestaña", "No había nada nuevo" in a.actualiza() and "desde-otra.txt" in a.dentro()["ahora"], p.text_content("#v-copias .entrada"))
    a.haz("window.suelta = null; navigator.locks.request('cipher-copia-' + C.hex(S.copy.copy.id), () => new Promise((r) => { window.suelta = r; })); await wait(50);")
    a.actualiza()
    ok("ni escriben las dos a la vez", "otra pestaña" in p.text_content("#voz"), p.text_content("#voz"))
    p.evaluate("() => suelta()")
    # en Windows, «Foto.txt» y «FOTO.txt» son el mismo fichero: quien pregunta por uno encuentra el otro
    a.haz("""const P = FileSystemDirectoryHandle.prototype, real = async (d, n) => { for await (const h of d.values()) if (h.name.toLowerCase() === n.toLowerCase()) return h.name; return n; };
      window.antes = {}; for (const f of ['getFileHandle', 'getDirectoryHandle', 'removeEntry']) { const g = antes[f] = P[f]; P[f] = async function (n, o) { return g.call(this, await real(this, n), o); }; }""")
    a.mete({"Foto.txt": "la foto"})
    a.actualiza()
    a.mueve(("Foto.txt", "paso.txt"), ("paso.txt", "FOTO.txt"))
    dice = a.actualiza()
    ok("cambiar solo las mayúsculas es cambiar de nombre", "1 fichero ha cambiado" in dice and "FOTO.txt" in a.dentro()["ahora"] and "Foto.txt" not in a.dentro()["ahora"], dice)
    a.saca("FOTO.txt")
    a.mete({"foto.txt": "otra foto distinta"})
    a.actualiza()
    p.click(".vistas button:has-text('Lista')")
    p.click('[aria-label="Eliminar FOTO.txt"]')
    ok("al eliminar, mira el nombre letra por letra", "En tu carpeta ya no está" in a.ventana(), p.text_content("#ventana"))
    p.click('#ventana >> text="Eliminarlo"')
    a.espera("() => !S.copy.copy.files.has('FOTO.txt') && !document.querySelector('dialog[open]')")
    ok("y no se lleva por delante otro que solo se distingue en eso", a.nube("Cosas")["foto.txt"][2] == "otra foto distinta" and a.dentro()["ahora"]["foto.txt"] == "otra foto distinta", list(a.nube("Cosas")))
    a.saca("foto.txt")
    a.haz("for (const f in antes) FileSystemDirectoryHandle.prototype[f] = antes[f]; await S.copy.copy.alone(() => S.copy.copy.remove(['foto.txt']));")
    # elegir mal la carpeta
    a.mete({"foto.jpg": "de otra cosa"}, "Distinta")
    p.evaluate("() => { elige.origen = 'Distinta'; }")
    p.click('#v-copias .lugares >> text="Cambiar"')
    a.espera("() => document.querySelector('#ventana').textContent.includes('no hay ninguno de los ficheros de esta copia')")
    ok("pregunta si la carpeta no se parece en nada", True)
    p.click("text=Dejarlo")
    ok("y se queda con la que había", a.haz("return S.copy.copy.source.name") == "Cosas")
    p.evaluate("() => { elige.origen = 'Nube/Copia de Cosas'; }")
    p.click('#v-copias .lugares >> text="Cambiar"')
    a.espera("() => document.querySelector('#voz').textContent.includes('la misma carpeta en los dos sitios')")
    ok("no deja que la copia sea su propia original", True)
    a.haz("const r = await navigator.storage.getDirectory(); await r.getDirectoryHandle('Mudada', { create: true });")
    a.mete({"Otra/c.txt": "c"}, "Mudada")
    p.evaluate("() => { elige.origen = 'Mudada'; }")
    p.click('#v-copias .lugares >> text="Cambiar"')
    a.espera("() => S.copy.copy.source.name === 'Mudada'")
    ok("si es la misma en otro sitio, sigue como si nada", "No había nada nuevo" in a.actualiza(), p.text_content("#v-copias .entrada"))
    a.limpia()
    # una segunda copia encima de otra, o dentro
    p.click("[data-vista=copias]")
    p.evaluate("() => { elige.origen = 'Distinta'; elige.destino = 'Nube/Copia de Cosas'; }")
    p.click("#v-copias >> text=Qué proteger")
    p.click("#v-copias >> text=Dónde dejarla")
    a.espera("() => document.querySelector('#v-copias .ojo[role=alert]').textContent.includes('es la copia de otra carpeta')")
    ok("no mete una copia dentro de otra", True)
    p.evaluate("() => { elige.origen = 'Nube/Copia de Cosas'; elige.destino = 'Nube2'; }")
    p.click("#v-copias >> text=Qué proteger")
    p.click("#v-copias >> text=Dónde dejarla")
    a.espera("() => document.querySelector('#v-copias .ojo[role=alert]').textContent.includes('ya es una copia cifrada')")
    ok("ni toma una copia por la carpeta original", True)
    p.evaluate("() => { elige.origen = 'Cosas'; elige.destino = 'Nube'; }")
    p.click("#v-copias >> text=Qué proteger")
    p.click("#v-copias >> text=Dónde dejarla")
    a.espera("() => document.querySelector('#v-copias .ojo[role=alert]').textContent.includes('Ahí ya hay una «Copia de Cosas»')")
    ok("ni empieza otra encima", True)
    # una antigua en el sitio de la buena
    viejo = a.haz("return [...new Uint8Array(await (await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Nube')).getDirectoryHandle('Copia de Cosas')).getFileHandle('indice.enc')).getFile()).arrayBuffer())]")
    a.mete({"Otra/c.txt": "c", "ultima.txt": "la última"}, "Mudada")
    a.haz("await wait(2100);")
    a.abre(CLAVE, "Actualizar")
    a.limpia()
    a.haz("await pon('Nube/Copia de Cosas/indice.enc', new Uint8Array(a[0]))", viejo)
    a.abre(CLAVE)
    ok("avisa si la copia es más antigua que la última hecha aquí", "es antigua" in p.text_content("#v-copias"), p.text_content("#v-copias"))
    a.actualiza()
    ok("y al actualizar queda bien", a.comprueba() and "ultima.txt" in a.dentro()["ahora"])
    # restos de un corte
    a.haz("await pon('Nube/Copia de Cosas/0000000000000000.enc', ''); await pon('Nube/Copia de Cosas/1111111111111111.enc.crswap', 'resto'); const n = Date.now; Date.now = () => n() + 2 * 3600000;")
    a.actualiza()
    ok("recoge los restos de un corte", not [n for n in a.nube() if n.startswith(("0000", "1111"))], list(a.nube()))
    a.cierra()


def t_vigilar(c, d):
    """Cifrar automáticamente lo que va llegando a la carpeta (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.mete({"a.txt": "uno"})
    a.crea()
    p.click("#v-copias label:has-text('Cifrar automáticamente lo nuevo')")
    a.espera("() => document.querySelector('#vigila').textContent.includes('No hay nada pendiente')")
    ok("se ve que está vigilando, también en la pestaña", p.title() == "Cipher: vigilando Cosas", p.title())
    p.click("[data-vista=inicio]")
    p.fill("#texto", "mientras, otra cosa")
    a.mete({"Dentro/b.txt": "dos"})
    a.espera("() => S.copy.copy.files.has('Dentro/b.txt') && !S.copy.watch.task", segundos=40)
    ok("cifra lo que llega sin pulsar nada", a.dentro()["ahora"] == {"a.txt": "uno", "Dentro/b.txt": "dos"}, a.dentro())
    ok("y sin estorbar", p.input_value("#texto") == "mientras, otra cosa" and p.is_visible("#texto"))
    antes = set(a.nube())
    a.mueve(("Dentro/b.txt", "Fuera/b.txt"))
    a.espera("() => S.copy.copy.files.has('Fuera/b.txt') && !S.copy.watch.task", segundos=40)
    ok("si algo cambia de sitio, lo sigue sin volver a cifrarlo", set(a.nube()) == antes and a.dentro()["ahora"] == {"a.txt": "uno", "Fuera/b.txt": "dos"}, a.dentro())
    p.click("[data-vista=copias]")
    a.saca("a.txt")
    a.espera("() => document.querySelector('#v-copias').textContent.includes('Un fichero ya solo está en la copia')", segundos=40)
    ok("se entera de lo que se borra", True)
    p.click("[data-vista=inicio]")
    # al rato de no tocar nada
    p.evaluate("() => { lastTouch = Date.now() - 11 * 60000; }")
    a.espera("() => S.copy && S.copy.veiled")
    ok("al rato se puede borrar todo de un clic", p.is_visible("#borrar-todo") and p.is_visible("#nota"))
    p.click("[data-vista=copias]")
    ok("la copia oculta lo que hay, pero sigue", "b.txt" not in p.text_content("#v-copias") and p.evaluate("() => !!S.copy.watch") and p.evaluate("() => document.querySelector('#texto').value") == "", p.text_content("#v-copias"))
    a.mete({"c.txt": "tres"})
    a.espera("() => S.copy.copy.files.has('c.txt') && !S.copy.watch.task", segundos=40)
    p.click("text=Ver la copia")
    p.fill("#pide-copia", "no es")
    p.keyboard.press("Enter")
    a.espera("() => document.querySelector('#ventana').textContent.includes('no es la clave')")
    p.fill("#pide-copia", CLAVE)
    p.keyboard.press("Enter")
    a.hecho()
    ok("para volver a verlo pide la clave", "Fuera" in p.text_content("#v-copias") and "c.txt" in p.text_content("#v-copias"), p.text_content("#v-copias"))
    # con la copia oculta, lo demás también se borra
    p.evaluate("() => { lastTouch = Date.now() - 11 * 60000; }")
    a.espera("() => S.copy && S.copy.veiled")
    p.evaluate("() => { S.mailbox = { seed: new Uint8Array(32).fill(7), name: 'x' }; window.semilla = S.mailbox.seed; lastTouch = Date.now() - 11 * 60000; }")
    a.espera("() => !S.mailbox && !!S.copy && semilla.every((x) => !x)")
    ok("con ella oculta, lo demás también se borra", True)
    a.limpia()
    ok("al borrar todo deja de vigilar", p.title() == "Cipher" and not p.evaluate("() => !!S.copy"))
    a.mete({"d.txt": "cuatro"})
    a.abre(CLAVE, "Actualizar")
    ok("la próxima vez se acuerda de que hay que vigilar", p.evaluate("() => !!S.copy.watch") and "d.txt" in p.text_content("#v-copias"))
    a.limpia()
    a.abre(CLAVE)
    ok("y la siguiente también", p.evaluate("() => !!S.copy.watch"))
    a.haz("await (await navigator.storage.getDirectory()).removeEntry('Cosas', { recursive: true });")
    p.evaluate("() => S.copy.watch.soon(0)")
    a.espera("() => document.querySelector('#v-copias').textContent.includes('ha dejado de vigilar')")
    ok("si la carpeta desaparece, lo dice", "No encuentro la carpeta" in p.text_content("#v-copias") and p.title() == "Cipher: ha dejado de vigilar", p.title())
    a.mete({"e.txt": "cinco"})
    p.evaluate("async () => { S.copy.copy.source = await showDirectoryPicker({ id: 'origen' }); startWatch(S.copy); }")
    p.reload()
    a.espera("() => !document.querySelector('#nota').hidden")
    ok("y si la página se recarga, también", "ha dejado de vigilar tu carpeta" in p.text_content("#nota"), p.text_content("#nota"))
    a.cierra()


def t_disco(c, d):
    """Abierta desde el disco no recuerda las carpetas: ahí todas las páginas comparten el almacenamiento"""
    if c.browser.browser_type.name != "chromium":
        return
    p = c.new_page()
    p.goto("file://" + os.path.join(RAIZ, "LICENSE"))
    p.evaluate("""() => new Promise((ok) => { const r = indexedDB.open('cipher', 1); r.onupgradeneeded = () => r.result.createObjectStore('copias', { keyPath: 'id' }).put({ id: 'aa', name: 'lo que recordaba la 2.1' }); r.onsuccess = () => { r.result.close(); ok(); }; })""")
    p.close()
    a = App(c)
    ok("olvida lo que recordaba la 2.1", a.espera("async () => !(await indexedDB.databases()).some((x) => x.name === 'cipher')"))
    a.p.click("[data-vista=copias]")
    a.espera("() => document.querySelector('#v-copias').textContent.includes('no recordará tus copias')")
    ok("y explica por qué", "Cipher en la web" in a.p.text_content("#v-copias"))
    a.cierra()


def t_fotos(c, d):
    """El visor: ampliar, mover, pasar con el dedo y seguir después de eliminar (solo Chromium)"""
    if c.browser.browser_type.name != "chromium":
        return
    a = Copias(c)
    p = a.p
    a.haz("for (const [n, w, h] of [['1', 2400, 1800], ['2', 600, 1800], ['3', 60, 40]]) { const cv = new OffscreenCanvas(w, h); cv.getContext('2d').fillRect(0, 0, w, h); await pon('Cosas/' + n + '.png', await cv.convertToBlob({ type: 'image/png' })); }")
    a.mete({"4.txt": "un texto", "5.exe": "MZ"})
    a.crea()
    cual = lambda: p.text_content("#t-visor") if p.evaluate("() => document.querySelector('#visor').open") else ""

    def foto(n):
        a.espera("(n) => { const i = document.querySelector('#visor img'); return document.querySelector('#t-visor').textContent === n && i && i.complete && i.naturalWidth; }", n)
        time.sleep(0.05)

    def caja():
        time.sleep(0.3)
        return p.evaluate("() => { const r = document.querySelector('#visor img').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }")

    p.click('.explorador [aria-label^="Ver "] >> nth=0')
    foto("1.png")
    entera = caja()
    ok("dice por cuál va", p.text_content("#visor header p") == "1 de 4", p.text_content("#visor header p"))
    p.mouse.move(300, 300)
    p.mouse.wheel(0, -300)
    cerca = caja()
    fijo = [round((300 - x[0]) / x[2], 2) == round((300 - entera[0]) / entera[2], 2) for x in (cerca,)]
    ok("con la rueda se amplía, y el punto que se señala no se mueve", cerca[2] > entera[2] * 1.5 and fijo == [True], (entera, cerca))
    p.mouse.down()
    p.mouse.move(340, 320, steps=4)
    p.mouse.up()
    ok("ampliada, se mueve arrastrando", caja()[:2] == [cerca[0] + 40, cerca[1] + 20], (cerca, caja()))
    p.keyboard.press("ArrowRight")
    ok("y con las flechas, sin pasar a otra", cual() == "1.png" and caja()[0] == cerca[0] - 50, caja())
    p.keyboard.press("0")
    ok("con el 0 vuelve a verse entera", caja() == entera, caja())
    p.mouse.dblclick(600, 400)
    ok("con doble clic, a su tamaño real", abs(caja()[2] - 2400) < 3 and p.get_attribute("[data-util=ampliar]", "aria-label") == "Ver entera", caja())
    p.click("[data-util=ampliar]")
    ok("el botón hace lo mismo", caja() == entera and p.get_attribute("[data-util=ampliar]", "aria-label") == "Ampliar", caja())
    # con el dedo
    cdp = c.new_cdp_session(p)
    toca = lambda tipo, *pts: cdp.send("Input.dispatchTouchEvent", {"type": tipo, "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(pts)]})

    def desliza(x0, x1):
        toca("touchStart", (x0, 400))
        for i in range(1, 9):
            toca("touchMove", (x0 + (x1 - x0) * i / 8, 400 + i))
        toca("touchEnd")

    desliza(700, 300)
    foto("2.png")
    ok("con el dedo, de lado, pasa a la siguiente", True)
    desliza(300, 700)
    foto("1.png")
    ok("y a la anterior", True)
    toca("touchStart", (500, 400), (540, 400))
    for i in range(1, 9):
        toca("touchMove", (500 - i * 10, 400), (540 + i * 10, 400))
    toca("touchEnd")
    ok("con dos dedos se amplía", caja()[2] > entera[2] * 3 and cual() == "1.png", caja())
    desliza(400, 440)
    ok("y con uno se mueve, sin pasar a otra", cual() == "1.png" and p.evaluate("() => visualViewport.scale") == 1)
    p.keyboard.press("0")
    desliza(300, 700)
    a.espera("() => (document.querySelector('#visor pre') || {}).textContent === 'un texto'")
    desliza(700, 300)
    foto("1.png")
    ok("también en los textos", True)

    # eliminar y seguir
    def elimina(boton):
        p.click("[data-util=papelera]")
        a.ventana()
        p.click(f"#ventana button:has-text('{boton}')")

    elimina("Dejarlo")
    ok("si se dice que no, sigue en la misma", cual() == "1.png" and "1.png" in a.nube("Cosas"))
    elimina("de los dos sitios")
    foto("2.png")
    ok("al eliminar una, enseña la siguiente", p.text_content("#visor header p") == "1 de 3" and sorted(a.nube("Cosas")) == ["2.png", "3.png", "4.txt", "5.exe"], sorted(a.nube("Cosas")))
    p.keyboard.press("ArrowLeft")
    a.espera("() => !!document.querySelector('#visor pre')")
    elimina("de los dos sitios")
    foto("3.png")
    ok("si era la última, la anterior", True)
    elimina("de los dos sitios")
    foto("2.png")
    elimina("de los dos sitios")
    a.espera("() => !document.querySelector('#visor').open")
    ok("y cuando no queda ninguna, se cierra", sorted(a.nube("Cosas")) == ["5.exe"], sorted(a.nube("Cosas")))
    ok("al cerrar no queda nada a la vista ni en memoria", p.evaluate("() => viewing === '' && !document.querySelector('#visor').childElementCount"))
    a.cierra()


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

    caido = []

    class Sitio(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            if caido:
                self.send_error(caido[0])
            else:
                super().do_GET()

        def translate_path(self, p):
            return super().translate_path(p.replace("/cipher/", "/", 1))

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Sitio, directory=RAIZ))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/cipher/" % srv.server_port
    a = App(c, base)
    ok("pide a los buscadores que no la incluyan", a.p.get_attribute("meta[name=robots]", "content") == "noindex")
    m = c.new_cdp_session(a.p).send("Page.getAppManifest")
    ok("el manifiesto es correcto", m["url"].endswith("manifest.webmanifest") and not m["errors"], m["errors"])
    a.espera("async () => { await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller; }")
    open(os.path.join(d, "plantilla.txt"), "w").close()
    p = c.new_page()
    p.route("**/lanza.html", lambda r: r.fulfill(status=200, content_type="text/html", body="<form method=post enctype='multipart/form-data' action='/cipher/'><input name=texto value='Compartido'><input type=file multiple name=ficheros id=f><button>va</button></form>"))
    p.goto(base + "lanza.html")
    p.set_input_files("#f", [os.path.join(MUESTRAS, "llave.bin"), os.path.join(d, "plantilla.txt")])
    p.click("button")
    fin = time.time() + 10
    while time.time() < fin and not (p.locator("#lista li").count() and p.input_value("#texto")):
        time.sleep(0.05)
    ok("recibe lo que se comparte", p.input_value("#texto") == "Compartido" and "llave.bin" in p.text_content("#lista"))
    ok("también los ficheros vacíos", "plantilla.txt" in p.text_content("#lista"), p.text_content("#lista"))
    ok("y no lo guarda en ningún sitio", "llave.bin" not in p.evaluate("async () => { const o = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) o.push(r.url); return o.join(); }"))
    p.goto(base + "?compartido=0123456789abcdef")
    a2 = p.wait_for_function("() => /no ha llegado/.test(document.querySelector('#voz').textContent)")
    ok("si lo compartido se pierde por el camino, lo dice", bool(a2))
    p.close()
    caido.append(503)
    a.p.goto(base)
    ok("si el servidor falla, sale la última que se vio", a.p.title() == "Cipher" and a.p.is_visible("#texto"), a.p.title())
    caido[0] = 404
    a.p.goto(base)
    ok("si la han retirado, no lo esconde", a.p.title() != "Cipher", a.p.title())
    caido.clear()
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
