#!/usr/bin/env python3
"""Genera src/kat.json: los resultados conocidos con los que la aplicación se comprueba al arrancar.

Los calcula cipher.py, que usa otra biblioteca (OpenSSL) y otro lenguaje: si el navegador coincide,
es que las dos implementaciones hacen lo mismo.

  python3 tools/gen_kat.py
"""
import base64
import hashlib
import hmac
import io
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [ROOT, os.path.join(ROOT, "tests")]
import antiguos  # noqa: E402
import cipher as C  # noqa: E402
from cryptography.hazmat.primitives.ciphers.aead import AESGCM, ChaCha20Poly1305  # noqa: E402

h = bytes.hex
key, nonce, aad, pt = bytes(range(32)), bytes(range(100, 112)), b"CIPHER-KAT", "Prueba conocida ñ".encode()
FAST = (C.KDF_ARGON2ID, 8192, 1, 1)
kat = {
    "aead": {"key": h(key), "nonce": h(nonce), "aad": h(aad), "pt": h(pt), "aes": h(AESGCM(key).encrypt(nonce, pt, aad)), "chacha": h(ChaCha20Poly1305(key).encrypt(nonce, pt, aad))},
    "hkdf": {"ikm": h(key), "salt": h(b"sal"), "info": h(b"CIPHER-v3/prueba"), "out": h(C.hkdf(key, b"sal", b"CIPHER-v3/prueba")), "mac": h(hmac.new(key, b"CIPHER-v3/prueba", hashlib.sha256).digest())},
    "argon2id": {"pw": "contraseña de prueba", "salt": h(bytes([7]) * 16), "m": 8192, "t": 2, "p": 2, "out": h(C.Kdf(2, 8192, 2, 2, bytes([7]) * 16).stretch("contraseña de prueba"))},
    "pbkdf2": {"pw": "password", "salt": h(b"salt"), "c": 4096, "out": h(hashlib.pbkdf2_hmac("sha256", b"password", b"salt", 4096, 32))},
    "files": [],
}


def lock(pw: str, **kw) -> C.Lock:
    k = C.Kdf(*FAST, bytes(range(16)))
    return C.Lock(k.stretch(pw), k, **kw)


def add(name: str, blob: bytes, content: bytes, **kw) -> None:
    kat["files"].append({"name": name, "blob": base64.b64encode(blob).decode(), "content": h(content), **kw})


def v3(items, locks, suite) -> bytes:
    out = io.BytesIO()
    C.create(out, items, locks, suite, 1700000000000, 16)
    return out.getvalue()


text = "Autocomprobación ✓ ñandú".encode()
add("Abre el formato v1", antiguos.v1("v1", b"texto v1"), b"texto v1", pw="v1")
add("Abre el formato v2", antiguos.v2("v2 ñ", text), text, pw="v2 ñ")
kf = hashlib.sha256(b"llave").digest()
code = C.new_recovery_code()
add("Abre un paquete con fichero llave", v3([C.Item.of(b"nota", kind="note"), C.Item.of(text, name="a/b.txt")], [lock("k", keyfile=kf)], 1), text, pw="k", keyfile=h(kf), entry=1)
add("Abre con el código de recuperación", v3([C.Item.of(text, kind="note")], [lock("k", keyfile=kf), lock(code, recovery=True)], 1), text, pw=code.lower())
seed = os.urandom(32)
add("Abre un buzón (X25519 y ML-KEM-768)", v3([C.Item.of(text, kind="note")], [C.Lock(mailbox=C.XWing.public_key(seed))], 1), text, seed=h(seed))
add("Abre el doble cifrado", v3([C.Item.of(text, kind="note")], [lock("doble")], 2), text, pw="doble")

with open(os.path.join(ROOT, "src", "kat.json"), "w", encoding="utf-8") as f:
    json.dump(kat, f, indent=1, ensure_ascii=False)
    f.write("\n")
print("src/kat.json:", len(kat["files"]) + 7, "comprobaciones")
