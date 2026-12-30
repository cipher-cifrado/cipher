"""Escribe los formatos v1 y v2, que la aplicación ya solo sabe leer. Únicamente para las pruebas."""
import hashlib
import hmac
import json
import os
import struct
import unicodedata

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


def v1(password: str, data: bytes, name: str | None = None, iterations: int = 1000) -> bytes:
    salt, iv = os.urandom(16), os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations, 32)
    if name is not None:
        n = name.encode()
        data = struct.pack("<H", len(n)) + n + data
    return b"BCPH\x01" + struct.pack("<I", iterations) + salt + iv + AESGCM(key).encrypt(iv, data, None)


def v2(password: str, data: bytes, name: str | None = None, keyfile: bytes | None = None, chunk_log2: int = 12) -> bytes:
    salt, prefix = os.urandom(16), os.urandom(7)
    head = b"BCPH" + bytes([2, 1 if keyfile else 0, 2]) + struct.pack("<II", 8192, 1) + bytes([1, chunk_log2]) + salt + prefix
    ikm = Argon2id(salt=salt, length=32, iterations=1, lanes=1, memory_cost=8192).derive(unicodedata.normalize("NFC", password).encode())
    hk = lambda info: HKDF(hashes.SHA256(), 32, keyfile or salt, info).derive(ikm)
    head += hmac.new(hk(b"CIPHER-v2/commit"), head, hashlib.sha256).digest()
    g = AESGCM(hk(b"CIPHER-v2/enc"))
    meta = {"t": "text", "s": len(data)} if name is None else {"t": "file", "n": name, "m": "", "d": 1700000000000, "s": len(data)}
    m = g.encrypt(prefix + bytes(4) + b"\x02", json.dumps(meta, separators=(",", ":")).encode(), head)
    out, size = head + struct.pack("<I", len(m)) + m, 1 << chunk_log2
    n = max(1, -(-len(data) // size))
    for i in range(n):
        out += g.encrypt(prefix + struct.pack(">I", i + 1) + bytes([1 if i == n - 1 else 0]), data[i * size:(i + 1) * size], head)
    return out
