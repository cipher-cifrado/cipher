#!/usr/bin/env python3
"""Hace un ejecutable con cipher.py, para quien no tiene Python, y mete dentro las licencias de todo lo que lleva.

  pip install cryptography pyinstaller pillow
  python tools/ejecutable.py                 dist/cipher-windows.exe (o sin .exe, si no es en Windows)
  dist/cipher-windows.exe licenses           las enseña
"""
import importlib.metadata
import os
import re
import subprocess
import sys
import sysconfig
import tempfile

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DENTRO = ["cryptography", "cffi", "pycparser", "pyinstaller"]


def lee(ruta: str) -> str:
    with open(ruta, encoding="utf-8", errors="replace") as f:
        return f.read().strip()


def licencias() -> str:
    python = next(p for p in (os.path.join(d, "LICENSE.txt") for d in (sys.base_prefix, sysconfig.get_path("stdlib"))) if os.path.isfile(p))
    partes = [("Cipher", lee(os.path.join(RAIZ, "LICENSE"))), ("Python " + sys.version.split()[0], lee(python))]
    for nombre in DENTRO:
        try:
            d = importlib.metadata.distribution(nombre)
        except importlib.metadata.PackageNotFoundError:
            continue  # cada versión de cryptography trae las que necesita
        textos = [lee(str(d.locate_file(f))) for f in d.files or [] if re.search(r"licen[cs]e|copying", f.name, re.I)]
        assert textos, f"{nombre} no trae su licencia"
        partes.append((f"{nombre} {d.version}" + (", que lleva dentro OpenSSL, con licencia Apache 2.0" if nombre == "cryptography" else ""), "\n\n".join(textos)))
    return "\n\n\n".join(f"{'=' * 78}\n{titulo}\n{'=' * 78}\n\n{texto}" for titulo, texto in partes) + "\n"


with tempfile.TemporaryDirectory() as d:
    ruta = os.path.join(d, "licencias.txt")
    with open(ruta, "w", encoding="utf-8", newline="\n") as f:
        f.write(licencias())
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--onefile", "--console", "--name", "cipher-windows", "--icon", os.path.join(RAIZ, "assets", "icono-192.png"),
                    "--add-data", ruta + os.pathsep + ".", "--distpath", os.path.join(RAIZ, "dist"), "--workpath", os.path.join(d, "obra"), "--specpath", d, os.path.join(RAIZ, "cipher.py")], check=True)
