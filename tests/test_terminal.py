#!/usr/bin/env python3
"""Usa cipher.py desde la terminal, orden por orden.

  python3 tests/test_terminal.py              necesita cryptography
  python3 tests/test_terminal.py PROGRAMA     lo mismo con otro ejecutable (el de Windows)
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

AQUI = os.path.dirname(os.path.abspath(__file__))
RAIZ = os.path.dirname(AQUI)
MUESTRAS = os.path.join(AQUI, "muestras")
PROGRAMA = [os.path.abspath(sys.argv[1])] if len(sys.argv) > 1 else [sys.executable, os.path.join(RAIZ, "cipher.py")]
CLAVE = "Contraseña con ñ y espacios"
CLAVE_COPIA = "Paraguas verde, 7 gatos ñ"
fallos: list = []


def ok(nombre: str, cond, extra="") -> None:
    print(("bien   " if cond else "FALLO  ") + nombre + (f"   -> {extra}" if not cond else ""), flush=True)
    if not cond:
        fallos.append(nombre)


class Orden:
    def __init__(self, *args, clave=CLAVE, entrada=None, **env):
        r = subprocess.run([*PROGRAMA, *args], input=entrada.encode() if isinstance(entrada, str) else entrada, capture_output=True,
                           env={**os.environ, "CIPHER_PASSWORD": clave, "PYTHONIOENCODING": "utf-8", **env})
        self.codigo, self.sale, self.queja = r.returncode, r.stdout.decode().replace("\r\n", "\n"), r.stderr.decode().replace("\r\n", "\n")
        self.bien = self.codigo == 0


def lee(p):
    with open(p, "rb") as f:
        return f.read()


def pon(p, b):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "wb") as f:
        f.write(b)


def main() -> int:
    with tempfile.TemporaryDirectory() as d:
        en = lambda *a: os.path.join(d, *a)
        cosas = {"Fotos/uno.jpg": os.urandom(2_200_000), "Fotos/Viaje/dos ñ.jpg": os.urandom(10), "vacío.txt": b"", "informe.pdf": b"%PDF informe"}
        for n, b in cosas.items():
            pon(en(*n.split("/")), b)

        o = Orden("encrypt", en("informe.pdf"))
        ok("cifrar deja el .enc al lado", o.bien and lee(en("informe.pdf.enc"))[:5] == b"BCPH\x03", o.queja)
        o = Orden("encrypt", en("informe.pdf"))
        ok("no pisa lo que ya existe", not o.bien and "ya existe" in o.queja.lower(), o.queja)
        ok("salvo que se pida", Orden("encrypt", "-f", en("informe.pdf")).bien)
        os.remove(en("informe.pdf"))
        o = Orden("decrypt", en("informe.pdf.enc"))
        ok("abrir lo devuelve con su nombre", o.bien and lee(en("informe.pdf")) == cosas["informe.pdf"], o.queja)
        os.remove(en("informe.pdf"))
        o = Orden("decrypt", en("informe.pdf.enc"), clave="otra")
        ok("con otra clave falla y no deja nada", o.codigo == 1 and "clave no es correcta" in o.queja and not os.path.exists(en("informe.pdf")), o.queja)

        o = Orden("encrypt", en("Fotos"), en("vacío.txt"), "-o", en("todo.enc"))
        ok("varias cosas en un solo fichero", o.bien, o.queja)
        o = Orden("list", en("todo.enc"))
        ok("list enseña lo que hay", all(n.split("/")[-1] in o.sale for n in ("uno.jpg", "dos ñ.jpg", "vacío.txt")), o.sale + o.queja)
        o = Orden("decrypt", en("todo.enc"), "-o", en("salida"))
        ok("y sale todo igual, con sus carpetas", o.bien and all(lee(en("salida", *n.split("/"))) == b for n, b in cosas.items() if n != "informe.pdf"), o.queja)
        ok("verify", Orden("verify", en("todo.enc"), en("informe.pdf.enc")).bien)
        b = bytearray(lee(en("todo.enc")))
        b[1_500_000] ^= 1
        pon(en("tocado.enc"), bytes(b))
        o = Orden("verify", en("tocado.enc"))
        ok("verify detecta un bit cambiado", o.codigo == 1, o.sale + o.queja)
        o = Orden("decrypt", en("tocado.enc"), "-o", en("salida2"))
        ok("y no se saca el fichero dañado", o.codigo == 1 and not os.path.exists(en("salida2", "Fotos", "uno.jpg")), o.queja)
        pon(en("corto.enc"), lee(en("todo.enc"))[:900_000])
        ok("cortado", Orden("verify", en("corto.enc")).codigo == 1)

        o = Orden("rekey", "--recovery", en("todo.enc"), CIPHER_NEW_PASSWORD="nueva")
        codigo = re.search(r"([0-9A-Z]{5}-){4}[0-9A-Z]{5}", o.sale + o.queja)
        ok("rekey cambia la clave y da un código", o.bien and codigo, o.sale + o.queja)
        ok("la antigua ya no vale", not Orden("verify", en("todo.enc")).bien)
        ok("la nueva sí", Orden("verify", en("todo.enc"), clave="nueva").bien)
        ok("y el código de recuperación, en minúsculas y sin guiones", codigo and Orden("verify", en("todo.enc"), clave=codigo.group().lower().replace("-", "")).bien)

        pon(en("llave.bin"), os.urandom(100))
        o = Orden("encrypt", "--keyfile", en("llave.bin"), "--level", "maximo", en("informe.pdf.enc"), "-o", en("doble.enc"))
        ok("nivel máximo con fichero llave", o.bien, o.queja)
        o = Orden("verify", en("doble.enc"))
        ok("sin la llave no se abre", o.codigo == 1 and "llave" in o.queja, o.queja)
        ok("con ella sí", Orden("verify", "--keyfile", en("llave.bin"), en("doble.enc")).bien)
        o = Orden("inspect", en("doble.enc"))
        ok("inspect no necesita la clave", o.bien and "512" in o.sale, o.sale + o.queja)

        o = Orden("text-encrypt", entrada="Un secreto ñ €\nen dos líneas\n")
        ok("text-encrypt", o.bien and o.sale.startswith("-----BEGIN CIPHER MESSAGE-----"), o.queja)
        r = Orden("text-decrypt", entrada="> " + o.sale.replace("\n", "\n> "))
        ok("text-decrypt, aunque venga citado", r.bien and r.sale.rstrip("\n") == "Un secreto ñ €\nen dos líneas", (r.sale, r.queja))
        pon(en("clave.txt"), (CLAVE + "\n").encode())
        ok("la clave puede venir de un fichero", Orden("text-decrypt", "--password-file", en("clave.txt"), clave="mala", entrada=o.sale).bien)

        o = Orden("mailbox-new", "Gestoría", "-o", en("buzon.enc"))
        enlace = re.search(r"https://\S+#para=\S+", o.sale + o.queja)
        ok("mailbox-new da un enlace", o.bien and enlace, (o.sale + o.queja)[:300])
        pon(en("carta.txt"), b"para el buzon")
        o = Orden("encrypt", "--to", enlace.group(), en("carta.txt"), clave="no se usa")
        ok("cifrar para un buzón no pide clave", o.bien, o.queja)
        ok("sin el buzón no se abre", not Orden("verify", en("carta.txt.enc")).bien)
        os.remove(en("carta.txt"))
        o = Orden("decrypt", "--mailbox", en("buzon.enc"), en("carta.txt.enc"), clave="no se usa", CIPHER_MAILBOX_PASSWORD=CLAVE)
        ok("con él, sí", o.bien and lee(en("carta.txt")) == b"para el buzon", o.queja)

        # la copia de una carpeta: cada .enc lleva dentro su nombre y su sitio
        c = os.path.join(MUESTRAS, "copia")
        o = Orden("decrypt", c, "-o", en("recuperada"), clave=CLAVE_COPIA)
        ok("recuperar una copia entera", o.bien and lee(en("recuperada", "Viaje", "Faro ñ.txt")) == b"un faro" and lee(en("recuperada", "lista.txt")) == b"pan y leche", o.queja)
        ok("y pide dónde dejarla", "-o" in Orden("decrypt", c, clave=CLAVE_COPIA).queja)
        ok("verify con una carpeta", Orden("verify", c, clave=CLAVE_COPIA).bien)

        pon(en("suelto.txt"), b"soltado encima")
        ok("si solo se le da un fichero, lo cifra", Orden(en("suelto.txt")).bien and os.path.exists(en("suelto.txt.enc")))
        os.remove(en("suelto.txt"))
        ok("y si está cifrado, lo abre", Orden(en("suelto.txt.enc")).bien and lee(en("suelto.txt")) == b"soltado encima")

        with open(os.path.join(MUESTRAS, "muestras.json"), encoding="utf-8") as f:
            info = json.load(f)
        for n, m in info["muestras"].items():
            llave = ["--keyfile", os.path.join(MUESTRAS, m["llave"])] if "llave" in m else []
            if "texto" in m:
                with open(os.path.join(MUESTRAS, n), encoding="utf-8") as f:
                    r = Orden("text-decrypt", clave=info["clave"], entrada=f.read())
                ok("formato anterior: " + n, r.sale.rstrip("\n") == m["texto"], r.queja)
            else:
                r = Orden("decrypt", *llave, "-o", en("viejo", n) + os.sep, os.path.join(MUESTRAS, n), clave=info["clave"])
                p = en("viejo", n, m["nombre"])
                ok("formato anterior: " + n, r.bien and hashlib.sha256(lee(p)).hexdigest() == m["sha256"], r.queja)

        o = Orden("decrypt", en("vacío.txt"))
        ok("un fichero que no es de Cipher", o.codigo == 1 and "Cipher" in o.queja and "Traceback" not in o.queja, o.queja)
        o = Orden("decrypt", en("no-existe.enc"))
        ok("un fichero que no existe", o.codigo == 1 and "Traceback" not in o.queja, o.queja)
        ok("sin argumentos enseña la ayuda", Orden().sale.startswith("uso: "))
    print("\n" + ("Todo correcto." if not fallos else "FALLOS: " + "; ".join(fallos)))
    return 1 if fallos else 0


if __name__ == "__main__":
    sys.exit(main())
