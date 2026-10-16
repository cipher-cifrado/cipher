"""Genera src/kat.json: vectores de prueba conocidos que la app comprueba en cada arranque.

Se calculan con la implementación Python (cryptography + argon2-cffi), independiente de la del
navegador, de modo que el autotest compara dos implementaciones distintas.
  python3 tools/gen_kat.py
"""
import sys, io, json, hashlib, base64, os, struct
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import cipher as C
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import hashes
from argon2.low_level import hash_secret_raw, Type
h = lambda b: b.hex()
key = bytes(range(32)); iv = bytes(range(100, 112)); aad = b"CIPHER-KAT"; pt = "Prueba conocida · ñ".encode()
kat = {}
kat["aesgcm"] = dict(key=h(key), iv=h(iv), aad=h(aad), pt=h(pt), ct=h(AESGCM(key).encrypt(iv, pt, aad)))
kat["pbkdf2"] = dict(pw=h(b"password"), salt=h(b"salt"), iter=4096, out=h(hashlib.pbkdf2_hmac("sha256", b"password", b"salt", 4096, 32)))
kat["hkdf"] = dict(ikm=h(bytes(32)), salt=h(b"sal"), info=h(C.INFO_ENC), out=h(HKDF(hashes.SHA256(), 32, b"sal", C.INFO_ENC).derive(bytes(32))))
kat["argon2id"] = dict(pw=h("contraseña de prueba".encode()), salt=h(bytes([7]) * 16), m=1024, t=2, p=2,
    out=h(hash_secret_raw("contraseña de prueba".encode(), bytes([7]) * 16, time_cost=2, memory_cost=1024, parallelism=2, hash_len=32, type=Type.ID)))
# Contenedor v2 completo (perfil reducido solo para el autotest)
C.PROFILES["kat"] = dict(kdf=C.KDF_ARGON2ID, p1=8192, p2=1, p3=1)
text = "Autotest CIPHER v2 ✓ — ñandú".encode()
out = io.BytesIO()
C.encrypt_stream(io.BytesIO(text), len(text), out, "kat-clave", {"t": "text"}, None, "kat", chunk_log2=12,
                 _salt=bytes(range(16)), _prefix=bytes(range(7)))
kat["v2"] = dict(pw="kat-clave", blob=base64.b64encode(out.getvalue()).decode(), pt=h(text))
# Contenedor v1 (formato antiguo) para probar compatibilidad
salt = bytes(16); iv1 = bytes(12); it = 1000
k1 = hashlib.pbkdf2_hmac("sha256", b"v1-clave", salt, it, 32)
v1 = b"BCPH" + bytes([1]) + struct.pack("<I", it) + salt + iv1 + AESGCM(k1).encrypt(iv1, b"texto v1", None)
kat["v1"] = dict(pw="v1-clave", blob=base64.b64encode(v1).decode(), pt=h(b"texto v1"))
with open(os.path.join(ROOT, "src", "kat.json"), "w") as f:
    json.dump(kat, f, indent=1)
print("src/kat.json actualizado")
