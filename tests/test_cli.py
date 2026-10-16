#!/usr/bin/env python3
"""Pruebas de cipher.py: ida y vuelta, fichero llave, perfiles, manipulación y truncado.

  python3 tests/test_cli.py
"""
import io
import os
import struct
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import cipher as C  # noqa: E402

PW = "Clave de prueba · ñandú"
FAILS = []


def check(name, ok):
    print(("OK   " if ok else "FAIL ") + name)
    if not ok:
        FAILS.append(name)


def enc(data, meta=None, kf=None, profile="standard", pw=PW):
    out = io.BytesIO()
    C.encrypt_stream(io.BytesIO(data), len(data), out, pw, meta or {"t": "text"}, kf, profile)
    return out.getvalue()


def dec(blob, kf=None, pw=PW):
    out = io.BytesIO()
    meta = C.decrypt_stream(io.BytesIO(blob), len(blob), out, pw, kf)
    return out.getvalue(), meta


def expect_error(blob, code, **kw):
    try:
        dec(blob, **kw)
        return False
    except C.CipherError as e:
        return e.code == code


def main():
    C.PROFILES["fast"] = dict(kdf=C.KDF_ARGON2ID, p1=8192, p2=1, p3=1)  # rápido, solo para pruebas
    cs = 1 << 20
    for size in (0, 1, cs - 1, cs, cs + 1, 3 * cs + 12345):
        data = os.urandom(size)
        got, meta = dec(enc(data, profile="fast"))
        check("ida y vuelta %d B" % size, got == data and meta["s"] == size)

    data = os.urandom(2 * cs + 10)
    blob = enc(data, {"t": "file", "n": "informe.pdf"}, profile="fast")
    check("nombre en metadatos", dec(blob)[1]["n"] == "informe.pdf")
    check("clave incorrecta -> BAD_KEY", expect_error(blob, "BAD_KEY", pw=PW + "x"))
    check("NFC: misma clave con tilde compuesta", dec(enc(b"x", profile="fast", pw="ñ"), pw="ñ")[0] == b"x")

    b = bytearray(blob); b[C.V2_HEADER_LEN + 4 + 200 + cs // 2] ^= 1
    check("byte alterado en bloque -> CORRUPT", expect_error(bytes(b), "CORRUPT"))
    b = bytearray(blob); b[20] ^= 1
    check("cabecera alterada -> BAD_KEY", expect_error(bytes(b), "BAD_KEY"))
    mlen = struct.unpack_from("<I", blob, C.V2_HEADER_LEN)[0]
    body = C.V2_HEADER_LEN + 4 + mlen
    check("truncado en frontera de bloque -> CORRUPT", expect_error(blob[: body + 2 * (cs + 16)], "CORRUPT"))
    swapped = blob[:body] + blob[body + cs + 16: body + 2 * (cs + 16)] + blob[body: body + cs + 16] + blob[body + 2 * (cs + 16):]
    check("bloques reordenados -> CORRUPT", expect_error(swapped, "CORRUPT"))
    check("no es CIPHER -> NOT_CIPHER", expect_error(b"hola mundo" * 10, "NOT_CIPHER"))

    kf = C.hashlib.sha256(b"contenido del fichero llave").digest()
    blob = enc(b"secreto", kf=kf, profile="compat")
    check("fichero llave: sin llave -> KEYFILE_REQUIRED", expect_error(blob, "KEYFILE_REQUIRED"))
    check("fichero llave: llave distinta -> BAD_KEY", expect_error(blob, "BAD_KEY", kf=C.hashlib.sha256(b"otra").digest()))
    check("fichero llave + PBKDF2: correcto", dec(blob, kf=kf)[0] == b"secreto")

    check("armadura de texto", C.dearmor(C.armor(blob)) == blob)
    check("nombres saneados", C.safe_name("../../etc/passwd") == "passwd" and C.safe_name("a\x00b?.txt") == "a_b_.txt")

    # CLI de extremo a extremo
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "datos.bin")
        with open(src, "wb") as f:
            f.write(os.urandom(150000))
        env = dict(os.environ, CIPHER_PASSWORD=PW)
        run = lambda *a: subprocess.run([sys.executable, os.path.join(ROOT, "cipher.py"), *a], env=env, capture_output=True, text=True)
        r1 = run("encrypt", "--profile", "compat", src)
        os.rename(src, src + ".orig")
        r2 = run("decrypt", src + ".enc")
        same = open(src, "rb").read() == open(src + ".orig", "rb").read() if os.path.exists(src) else False
        check("CLI encrypt/decrypt", r1.returncode == 0 and r2.returncode == 0 and same)
        r3 = run("inspect", src + ".enc")
        check("CLI inspect", "PBKDF2" in r3.stdout)

    print("\n%d fallos" % len(FAILS) if FAILS else "\nTodo correcto")
    return 1 if FAILS else 0


if __name__ == "__main__":
    raise SystemExit(main())
