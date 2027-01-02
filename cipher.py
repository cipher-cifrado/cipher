#!/usr/bin/env python3
"""
Cipher en la terminal. Compatible byte a byte con cipher.html.

Para qué sirve:
  * abrir tus .enc sin navegador, hoy o dentro de muchos años (abre los formatos v1, v2 y v3),
  * cifrar desde scripts o por lotes,
  * comprobar el formato con una segunda implementación independiente (docs/FORMATO.md).

Instalación:  pip install cryptography      (versión 48 o posterior)

Lo más habitual:
  python cipher.py encrypt informe.pdf                 crea informe.pdf.enc
  python cipher.py encrypt fotos/ notas.txt -o viaje.enc   varias cosas en un solo .enc
  python cipher.py decrypt viaje.enc                   recupera los ficheros con su nombre
  python cipher.py list viaje.enc                      enseña qué hay dentro sin sacarlo
  python cipher.py rekey viaje.enc                     cambia la clave sin volver a cifrar
  echo "hola" | python cipher.py text-encrypt          devuelve un mensaje para pegar
  python cipher.py mailbox-new Ana                     crea un buzón para que otros te cifren cosas

La clave se pide por teclado. En scripts: variable CIPHER_PASSWORD o --password-file FICHERO.

Licencia MIT, © 2026 Rafael Karino Arillo. https://github.com/cipher-cifrado/cipher
"""

from __future__ import annotations

import argparse
import base64
import getpass
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import stat
import struct
import sys
import tempfile
import time
import unicodedata
from dataclasses import dataclass, field
from typing import BinaryIO, Callable, Iterator, Optional

try:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM, ChaCha20Poly1305
    from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
except ImportError as _e:  # pragma: no cover
    sys.stderr.write("Falta la biblioteca de cifrado. Instálala con:  pip install --upgrade cryptography\n")
    raise SystemExit(2) from _e

VERSION = "2.7.2"

# --------------------------------------------------------------------------- #
# Constantes del formato (docs/FORMATO.md)
# --------------------------------------------------------------------------- #
MAGIC = b"BCPH"
PREAMBLE = 24
TAG = 16
SUITE_AES, SUITE_DOUBLE = 1, 2
KDF_PBKDF2, KDF_ARGON2ID = 1, 2
SLOT_PASSWORD, SLOT_MAILBOX = 1, 2
NEEDS_KEYFILE, IS_RECOVERY = 1, 2
KEM_XWING, KEM_CT = 1, 1120
CHUNK_LOG2 = 20
MIN_CONTENT = 128
MAX_MANIFEST = 32 * 1024 * 1024
MAX_ARGON2 = 16_777_216  # memoria en KiB por pasadas: lo que puede pedir una cerradura, y también todas las de un fichero
MAX_PBKDF2 = 10_000_000
MAX_TIME = 8.64e15  # la fecha más lejana que entiende JavaScript, en milisegundos
MAX_CARD_NAME = 200  # bytes
MAX_KEYFILE = 500_000_000
NONCE0 = bytes(12)

LEVELS = {
    "alto": (SUITE_AES, (KDF_ARGON2ID, 262144, 3, 1)),
    "maximo": (SUITE_DOUBLE, (KDF_ARGON2ID, 524288, 4, 1)),
}

# Los códigos de recuperación son 120 bits al azar: no necesitan el paso caro.
RECOVERY_KDF = (KDF_ARGON2ID, 8192, 1, 1)

MESSAGES = {
    "NOT_CIPHER": "Esto no está cifrado con Cipher.",
    "VERSION": "Está cifrado con una versión de Cipher más nueva que esta. Actualiza Cipher para abrirlo.",
    "HEADER": "El principio del fichero está dañado y no se puede leer.",
    "DAMAGED": "Está dañado o alguien lo ha modificado.",
    "TRUNCATED": "Está incompleto o dañado. Vuelve a descargarlo o a copiarlo.",
    "BAD_KEY": "La clave no es correcta.",
    "BAD_KEY_OR_KEYFILE": "La clave o el fichero llave no son correctos.",
    "KEYFILE_REQUIRED": "Se cifró con un fichero llave. Añádelo con --keyfile.",
    "MAILBOX_REQUIRED": "Está cifrado para un buzón. Indica el fichero del buzón con --mailbox.",
    "BAD_MAILBOX": "Está cifrado para otro buzón, no para este.",
    "MEMORY": "Este equipo no tiene memoria libre suficiente para comprobar la clave.",
}


class CipherError(Exception):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(MESSAGES.get(code, detail or code))
        self.code, self.detail = code, detail


# --------------------------------------------------------------------------- #
# Primitivas
# --------------------------------------------------------------------------- #
def hkdf(ikm: bytes, salt: bytes, info: bytes, length: int = 32) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def hmac256(key: bytes, data: bytes) -> bytes:
    return hmac.new(key, data, hashlib.sha256).digest()


def label(name: str, *extra: int) -> bytes:
    return b"CIPHER-v3/" + name.encode() + bytes([0, *extra])


def key_len(suite: int) -> int:
    return 64 if suite == SUITE_DOUBLE else 32


def overhead(suite: int) -> int:
    return 2 * TAG if suite == SUITE_DOUBLE else TAG


class Suite:
    """AES-256-GCM y, si el nivel es máximo, ChaCha20-Poly1305 por encima con otra clave."""

    def __init__(self, suite: int, keys: bytes) -> None:
        self.inner = AESGCM(keys[:32])
        self.outer = ChaCha20Poly1305(keys[32:64]) if suite == SUITE_DOUBLE else None

    def seal(self, nonce: bytes, aad: bytes, plain: bytes) -> bytes:
        c = self.inner.encrypt(nonce, plain, aad)
        return self.outer.encrypt(nonce, c, aad) if self.outer else c

    def open(self, nonce: bytes, aad: bytes, sealed: bytes) -> bytes:
        return self.inner.decrypt(nonce, self.outer.decrypt(nonce, sealed, aad) if self.outer else sealed, aad)


def nonce(index: int, last: bool) -> bytes:
    return index.to_bytes(11, "big") + bytes([1 if last else 0])


@dataclass(frozen=True)
class Kdf:
    id: int
    p1: int
    p2: int
    p3: int
    salt: bytes

    def check(self) -> "Kdf":
        if self.id == KDF_ARGON2ID:
            ok = 8192 <= self.p1 <= 2097152 and 1 <= self.p2 <= 20 and 1 <= self.p3 <= 16 and self.p1 * self.p2 <= MAX_ARGON2
        else:
            ok = self.id == KDF_PBKDF2 and 100_000 <= self.p1 <= MAX_PBKDF2 and self.p2 == 0 and self.p3 == 0
        if not ok:
            raise CipherError("HEADER", "derivación de clave fuera de los límites admitidos")
        return self

    def stretch(self, password: str, version: int = 3) -> bytes:
        """De la clave escrita a 32 bytes: el paso caro a propósito."""
        raw = password_bytes(password, version)
        if self.id == KDF_PBKDF2:
            return hashlib.pbkdf2_hmac("sha256", raw, self.salt, self.p1, 32)
        try:
            return Argon2id(salt=self.salt, length=32, iterations=self.p2, lanes=self.p3, memory_cost=self.p1).derive(raw)
        except MemoryError as e:
            raise CipherError("MEMORY") from e

    def describe(self) -> str:
        if self.id == KDF_ARGON2ID:
            return f"Argon2id, {self.p1 // 1024} MiB, {self.p2} pasadas" + (f", {self.p3} carriles" if self.p3 > 1 else "")
        return f"PBKDF2-SHA256, {self.p1:,} iteraciones".replace(",", ".")


# --------------------------------------------------------------------------- #
# Claves escritas y códigos de recuperación
# --------------------------------------------------------------------------- #
B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def _luhn32(digits: list[int]) -> int:
    total, double = 0, True
    for d in reversed(digits):
        x = d * 2 if double else d
        total += x // 32 + x % 32
        double = not double
    return (32 - total % 32) % 32


def new_recovery_code() -> str:
    digits = [b & 31 for b in os.urandom(24)]
    digits.append(_luhn32(digits))
    s = "".join(B32[d] for d in digits)
    return "-".join(s[i:i + 5] for i in range(0, 25, 5))


def read_recovery_code(text: str) -> Optional[str]:
    s = re.sub(r"[\s\-–—_.]", "", text.upper()).replace("I", "1").replace("L", "1").replace("O", "0")
    if len(s) != 25 or any(c not in B32 for c in s):
        return None
    digits = [B32.index(c) for c in s]
    if _luhn32(digits[:24]) != digits[24]:
        return None
    return "-".join(s[i:i + 5] for i in range(0, 25, 5))


def password_bytes(password: str, version: int) -> bytes:
    if version == 1:
        return password.encode("utf-8")
    code = read_recovery_code(password) if version >= 3 else None
    return (code or unicodedata.normalize("NFC", password)).encode("utf-8")


def keyfile_digest(path: Optional[str], new: bool = False) -> Optional[bytes]:
    """`new`: para cifrar con él. Al abrir vale cualquiera, porque hasta la 2.7.1 no se miraba."""
    if not path:
        return None
    h, size = hashlib.sha256(), 0
    with open(path, "rb") as f:
        for blk in iter(lambda: f.read(1 << 20), b""):
            h.update(blk)
            size += len(blk)
    if new and not size:
        raise CipherError("KEYFILE", "Ese fichero llave está vacío: no protege nada. Elige otro.")
    if new and size > MAX_KEYFILE:
        raise CipherError("KEYFILE", "Elige un fichero llave de 500 MB como mucho, para que la aplicación también pueda usarlo.")
    return h.digest()


# --------------------------------------------------------------------------- #
# Buzones: X-Wing (X25519 + ML-KEM-768)
# --------------------------------------------------------------------------- #
class XWing:
    LABEL = b"\\.//^\\"

    @staticmethod
    def _mlkem():
        try:
            from cryptography.hazmat.primitives.asymmetric import mlkem
            return mlkem
        except ImportError as e:  # pragma: no cover
            raise SystemExit("Los buzones necesitan una versión reciente:  pip install --upgrade cryptography") from e

    @classmethod
    def _expand(cls, seed: bytes):
        e = hashlib.shake_256(seed).digest(96)
        return cls._mlkem().MLKEM768PrivateKey.from_seed_bytes(e[:64]), X25519PrivateKey.from_private_bytes(e[64:])

    @classmethod
    def _combine(cls, ss_m: bytes, ss_x: bytes, ct_x: bytes, pk_x: bytes) -> bytes:
        return hashlib.sha3_256(ss_m + ss_x + ct_x + pk_x + cls.LABEL).digest()

    @classmethod
    def public_key(cls, seed: bytes) -> bytes:
        m, x = cls._expand(seed)
        return m.public_key().public_bytes_raw() + x.public_key().public_bytes_raw()

    @classmethod
    def encapsulate(cls, public: bytes) -> tuple[bytes, bytes]:
        ss_m, ct_m = cls._mlkem().MLKEM768PublicKey.from_public_bytes(public[:1184]).encapsulate()
        eph = X25519PrivateKey.generate()
        ct_x = eph.public_key().public_bytes_raw()
        ss_x = eph.exchange(X25519PublicKey.from_public_bytes(public[1184:]))
        return ct_m + ct_x, cls._combine(ss_m, ss_x, ct_x, public[1184:])

    @classmethod
    def decapsulate(cls, ct: bytes, seed: bytes) -> bytes:
        m, x = cls._expand(seed)
        ss_x = x.exchange(X25519PublicKey.from_public_bytes(ct[1088:]))
        return cls._combine(m.decapsulate(ct[:1088]), ss_x, ct[1088:], x.public_key().public_bytes_raw())


def mailbox_card(public: bytes, name: str) -> bytes:
    return bytes([1, KEM_XWING]) + public + card_name(name)


def card_name(name: str) -> bytes:
    b = name.encode("utf-8")
    if not 1 <= len(b) <= MAX_CARD_NAME:
        raise CipherError("NAME", f"El nombre del buzón es demasiado largo: {len(b)} bytes, y caben {MAX_CARD_NAME}." if b else "El buzón necesita un nombre.")
    return b


def read_mailbox_card(text: str) -> tuple[bytes, str]:
    """Admite el enlace completo (…#para=…) o solo la ficha."""
    m = re.search(r"para=([A-Za-z0-9_-]+)", text)
    b = from_base64(m.group(1) if m else text.strip())
    try:
        if not b or not 1218 <= len(b) <= 1218 + MAX_CARD_NAME or b[0] != 1 or b[1] != KEM_XWING:
            raise ValueError("ficha")
        XWing.encapsulate(b[2:1218])  # una clave que no vale da ValueError
        return b[2:1218], b[1218:].decode("utf-8")
    except ValueError as e:
        raise CipherError("CARD", "Eso no es el enlace de un buzón de Cipher.") from e


# --------------------------------------------------------------------------- #
# Cabecera
# --------------------------------------------------------------------------- #
@dataclass
class Slot:
    type: int
    flags: int = 0
    kdf: Optional[Kdf] = None
    salt: bytes = b""
    ct: bytes = b""
    wrapped: bytes = b""

    @property
    def keyfile(self) -> bool:
        return bool(self.flags & NEEDS_KEYFILE)


@dataclass
class Header:
    version: int
    id: bytes
    length: int
    raw: bytes = b""
    suite: int = SUITE_AES
    chunk: int = 0
    slots: list[Slot] = field(default_factory=list)
    kdfs: list[Kdf] = field(default_factory=list)
    mac: bytes = b""
    # solo v1 y v2
    iv: bytes = b""
    keyfile: bool = False

    @property
    def seal(self) -> str:
        """El número del sello que enseña la aplicación."""
        h = self.id[:4].hex().upper()
        return f"{h[:4]} {h[4:]}"


def parse_header(b: bytes) -> Header:
    if len(b) < 5 or b[:4] != MAGIC:
        raise CipherError("NOT_CIPHER")
    v = b[4]
    if v == 1:
        if len(b) < 37:
            raise CipherError("TRUNCATED")
        it = struct.unpack_from("<I", b, 5)[0]
        if not 1000 <= it <= 10_000_000:
            raise CipherError("HEADER")
        return Header(1, b[9:25], 37, kdfs=[Kdf(KDF_PBKDF2, it, 0, 0, b[9:25])], iv=b[25:37])
    if v == 2:
        if len(b) < 72:
            raise CipherError("TRUNCATED")
        if b[5] & ~1 or not 12 <= b[16] <= 24:
            raise CipherError("HEADER")
        kdf = Kdf(b[6], *struct.unpack_from("<II", b, 7), b[15], b[17:33]).check()
        return Header(2, kdf.salt, 72, raw=b[:72], chunk=1 << b[16], kdfs=[kdf], iv=b[33:40], mac=b[40:72], keyfile=bool(b[5] & 1))
    if v != 3:
        raise CipherError("VERSION")
    if len(b) < 27:
        raise CipherError("TRUNCATED")
    suite = b[5]
    if suite not in (SUITE_AES, SUITE_DOUBLE) or not 16 <= b[6] <= 24 or b[7]:
        raise CipherError("HEADER")
    end = 27 + struct.unpack_from("<H", b, 24)[0]
    if len(b) < end + 32:
        raise CipherError("TRUNCATED")
    wrapped = 32 + overhead(suite)
    slots, kdfs, o = [], [], 27
    for _ in range(b[26]):
        if o + 3 > end:
            raise CipherError("HEADER")
        kind, n = b[o], struct.unpack_from("<H", b, o + 1)[0]
        body, o = b[o + 3:o + 3 + n], o + 3 + n
        if o > end:
            raise CipherError("HEADER")
        if kind == SLOT_PASSWORD:
            if n != 43 + wrapped or body[0] & ~3:
                raise CipherError("HEADER")
            kdf = Kdf(body[1], *struct.unpack_from("<II", body, 2), body[10], body[11:27]).check()
            slots.append(Slot(kind, body[0], kdf, salt=body[27:43], wrapped=body[43:]))
            if kdf not in kdfs:
                kdfs.append(kdf)
        elif kind == SLOT_MAILBOX:
            if n != 1 + KEM_CT + wrapped or body[0] != KEM_XWING:
                raise CipherError("HEADER")
            slots.append(Slot(kind, ct=body[1:1 + KEM_CT], wrapped=body[1 + KEM_CT:]))
    if o != end or not b[26]:
        raise CipherError("HEADER")
    # Cada una puede estar dentro de los límites y, entre todas, tener el equipo ocupado una hora.
    if sum(k.p1 * k.p2 for k in kdfs) > MAX_ARGON2 or sum(k.p1 for k in kdfs if k.id == KDF_PBKDF2) > MAX_PBKDF2:
        raise CipherError("HEADER", "demasiadas derivaciones de clave")
    kdfs.sort(key=lambda k: k.p1 * k.p2)
    return Header(3, b[8:24], end + 32, b[:end], suite, 1 << b[6], slots, kdfs, b[end:end + 32])


@dataclass
class Lock:
    """Una forma de abrir el fichero: una clave (ya pasada por Kdf.stretch) o un buzón."""
    master: bytes = b""
    kdf: Optional[Kdf] = None
    keyfile: Optional[bytes] = None
    recovery: bool = False
    mailbox: Optional[bytes] = None  # clave pública


def _slot_cipher(suite: int, slot: Slot, secret: bytes, file_id: bytes) -> Suite:
    if slot.type == SLOT_MAILBOX:
        return Suite(suite, hkdf(secret, file_id, label("mailbox", suite), key_len(suite)))
    return Suite(suite, hkdf(secret, slot.salt, label("password", suite, slot.flags), key_len(suite)))


def build_header(preamble: bytes, file_key: bytes, locks: list[Lock], rnd: Callable[[int], bytes] = os.urandom) -> bytes:
    suite, file_id, area = preamble[5], preamble[8:24], b""
    for lk in locks:
        if lk.mailbox is not None:
            ct, secret = XWing.encapsulate(lk.mailbox)
            slot = Slot(SLOT_MAILBOX)
            body = bytes([KEM_XWING]) + ct
        else:
            k = lk.kdf
            slot = Slot(SLOT_PASSWORD, (NEEDS_KEYFILE if lk.keyfile else 0) | (IS_RECOVERY if lk.recovery else 0), k, rnd(16))
            secret = lk.master + (lk.keyfile or b"")
            body = bytes([slot.flags, k.id]) + struct.pack("<II", k.p1, k.p2) + bytes([k.p3]) + k.salt + slot.salt
        body += _slot_cipher(suite, slot, secret, file_id).seal(NONCE0, preamble, file_key)
        area += bytes([slot.type]) + struct.pack("<H", len(body)) + body
    raw = preamble + struct.pack("<H", len(area)) + bytes([len(locks)]) + area
    return raw + hmac256(hkdf(file_key, file_id, label("header")), raw)


# --------------------------------------------------------------------------- #
# Cifrar
# --------------------------------------------------------------------------- #
@dataclass
class Item:
    """Algo que meter en el fichero cifrado."""
    open: Callable[[], BinaryIO]
    size: int
    name: str = ""
    kind: str = ""      # "" fichero, "note" texto, "mailbox" llave de un buzón
    type: str = ""
    mtime: int = 0      # milisegundos

    @classmethod
    def of(cls, data: bytes, **kw) -> "Item":
        return cls(lambda: io.BytesIO(data), len(data), **kw)

    def manifest(self) -> dict:
        if self.kind:
            return {"k": self.kind, "s": self.size}
        d = {"n": well_formed(self.name), "s": self.size}
        if self.type:
            d["t"] = self.type
        if self.mtime:
            d["m"] = self.mtime
        return d


def well_formed(s: str) -> str:
    """Un nombre con bytes que no son texto, o con medio carácter suelto, no se puede guardar en UTF-8."""
    return re.sub("[\ud800-\udfff]", "\ufffd", s)


def read_json(b: bytes) -> dict:
    """Lo que viene en un índice lo ha escrito quien sabía la clave, que no tiene por qué haber sido Cipher. Aquí se lee
    igual que en la aplicación: sin NaN ni Infinity, y con los números enormes como infinitos."""
    def no(x: str):
        raise ValueError(x)
    try:
        m = json.loads(b.decode("utf-8"), parse_constant=no, parse_int=lambda s: int(s) if len(s) < 20 else float(s))
    except RecursionError as e:
        raise ValueError("demasiado anidado") from e
    if not isinstance(m, dict):
        raise ValueError("no es un objeto")
    return m


def exact_size(x) -> int:
    """Un tamaño: entero, no negativo y exacto también en JavaScript."""
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not 0 <= x < 2 ** 53 or x != int(x):
        raise ValueError("tamaño")
    return int(x)


def moment(x) -> int:
    """Una fecha en milisegundos, o 0 si no lo es."""
    return int(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and abs(x) <= MAX_TIME else 0


def padded_size(n: int) -> int:
    """Padmé: oculta el tamaño exacto; crece como mucho un 12 % (menos de un 3 % en ficheros grandes)."""
    if n <= MIN_CONTENT:
        return MIN_CONTENT
    e = n.bit_length() - 1
    grain = 1 << (e - e.bit_length())
    return -(-n // grain) * grain


Progress = Optional[Callable[[int, int], None]]


def create(out: BinaryIO, items: list[Item], locks: list[Lock], suite: int = SUITE_AES, created: int = 0,
           chunk_log2: int = CHUNK_LOG2, progress: Progress = None, rnd: Callable[[int], bytes] = os.urandom) -> bytes:
    """Escribe un fichero v3 completo en `out`. Devuelve la clave interna, para poder comprobarlo después."""
    file_id, file_key, chunk = rnd(16), rnd(32), 1 << chunk_log2
    preamble = MAGIC + bytes([3, suite, chunk_log2, 0]) + file_id
    manifest = json.dumps({"c": created, "e": [i.manifest() for i in items]}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(manifest) > MAX_MANIFEST:
        raise CipherError("MANIFEST", "Son demasiados ficheros para un solo .enc.")
    real = 4 + len(manifest) + sum(i.size for i in items)
    total = padded_size(real)

    out.write(build_header(preamble, file_key, locks, rnd))
    cipher = Suite(suite, hkdf(file_key, file_id, label("payload", suite), key_len(suite)))

    def stream() -> Iterator[bytes]:
        yield struct.pack("<I", len(manifest)) + manifest
        for it in items:
            left = it.size
            with it.open() as f:
                while left:
                    d = f.read(min(chunk, left))
                    if not d:
                        raise CipherError("READ", f"«{it.name}» ha cambiado mientras se cifraba.")
                    left -= len(d)
                    yield d
        left = total - real
        while left:
            n = min(chunk, left)
            left -= n
            yield bytes(n)

    n, i, buf, done = -(-total // chunk), 0, bytearray(), 0
    for piece in stream():
        buf += piece
        while len(buf) >= chunk or (done + len(buf) == total and buf):
            block = bytes(buf[:chunk])
            del buf[:chunk]
            out.write(cipher.seal(nonce(i, i == n - 1), preamble, block))
            i, done = i + 1, done + len(block)
            if progress:
                progress(done, total)
    assert i == n and done == total
    return file_key


# --------------------------------------------------------------------------- #
# Abrir
# --------------------------------------------------------------------------- #
@dataclass
class Entry:
    kind: str
    name: str
    size: int
    type: str = ""
    mtime: int = 0
    at: int = 0


class Container:
    """Un fichero cifrado ya abierto: sabe qué contiene y va descifrando lo que se le pide."""

    def __init__(self, f: BinaryIO, password: Optional[str] = None, keyfile: Optional[bytes] = None,
                 mailbox: Optional[bytes] = None, legacy_text: bool = False, masters: Optional[dict] = None,
                 file_key: Optional[bytes] = None) -> None:
        self.f = f
        self.size = f.seek(0, os.SEEK_END)
        self.h = h = parse_header(self._read(0, min(self.size, 65600)))
        self.entries: list[Entry] = []
        self.created = 0
        self.file_key = file_key
        cache = masters if masters is not None else {}
        got: dict[Kdf, bytes] = {}
        opener = {1: self._open_v1, 2: self._open_v2, 3: self._open_v3}[h.version]
        steps = h.kdfs if password is not None and not file_key else []
        for k in steps:  # de la derivación más barata a la más cara, hasta que una abra
            if (k, h.version) not in cache:
                cache[(k, h.version)] = k.stretch(password, h.version)
            got[k] = cache[(k, h.version)]
            try:
                return opener(got, keyfile, mailbox, legacy_text)
            except CipherError as e:
                if k is steps[-1] or e.code not in ("BAD_KEY", "BAD_KEY_OR_KEYFILE", "KEYFILE_REQUIRED"):
                    raise
        opener(got, keyfile, mailbox, legacy_text)

    def _read(self, offset: int, n: int) -> bytes:
        self.f.seek(offset)
        return self.f.read(n)

    # ---- v3
    def _open_v3(self, got, keyfile, mailbox, _legacy) -> None:
        h = self.h
        self.preamble = h.raw[:PREAMBLE]
        self.file_key = self.file_key or self._unlock(got, keyfile, mailbox)
        if not hmac.compare_digest(hmac256(hkdf(self.file_key, h.id, label("header")), h.raw), h.mac):
            raise CipherError("DAMAGED", "la cabecera no coincide con su firma")
        self.cipher = Suite(h.suite, hkdf(self.file_key, h.id, label("payload", h.suite), key_len(h.suite)))
        self.over = overhead(h.suite)
        body, self.step = self.size - h.length, h.chunk + self.over
        self.n = -(-body // self.step)
        self.last = body - (self.n - 1) * self.step
        if self.n < 1 or self.last <= self.over:
            raise CipherError("TRUNCATED")
        self.total = body - self.n * self.over
        self._cache: tuple[int, bytes] = (-1, b"")
        self._block(self.n - 1)  # si el último bloque está en su sitio, el fichero está entero
        mlen = struct.unpack("<I", b"".join(self._range(0, 4)))[0]
        if mlen > MAX_MANIFEST or 4 + mlen > self.total:
            raise CipherError("DAMAGED")
        try:
            m = read_json(b"".join(self._range(4, mlen)))
            at = 4 + mlen
            if not isinstance(m["e"], list):
                raise ValueError("lista")
            for e in m["e"]:
                kind, name, size, type_ = e.get("k"), e.get("n"), exact_size(e["s"]), e.get("t")
                kind = "" if kind is None else kind
                if kind and name is None:
                    name = ""
                if not isinstance(kind, str) or not isinstance(name, str):
                    raise ValueError("entrada")
                self.entries.append(Entry(kind, well_formed(name), size, type_ if isinstance(type_, str) else "", moment(e.get("m")), at))
                at += size
            self.created = moment(m.get("c"))
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            raise CipherError("DAMAGED", "índice ilegible") from e
        if padded_size(at) != self.total:
            raise CipherError("DAMAGED", "el tamaño no cuadra con el índice")
        self.real = at

    def _unlock(self, got, keyfile, mailbox) -> bytes:
        tried = missing = used_kf = False
        for s in self.h.slots:
            if s.type == SLOT_PASSWORD:
                if s.kdf not in got:
                    continue
                tried = True
                if s.keyfile and not keyfile:
                    missing = True
                    continue
                used_kf = used_kf or s.keyfile
                secret = got[s.kdf] + (keyfile if s.keyfile else b"")
            elif mailbox:
                tried = True
                try:
                    secret = XWing.decapsulate(s.ct, mailbox)
                except ValueError:  # no lo ha podido hacer ningún Cipher
                    continue
            else:
                continue
            try:
                return _slot_cipher(self.h.suite, s, secret, self.h.id).open(NONCE0, self.h.raw[:PREAMBLE], s.wrapped)
            except InvalidTag:
                continue
        if missing:
            raise CipherError("KEYFILE_REQUIRED")
        if mailbox and not got:
            raise CipherError("BAD_MAILBOX")
        if not tried:
            raise CipherError("MAILBOX_REQUIRED" if any(s.type == SLOT_MAILBOX for s in self.h.slots) else "BAD_KEY")
        raise CipherError("BAD_KEY_OR_KEYFILE" if used_kf else "BAD_KEY")

    def _block(self, i: int) -> bytes:
        if self._cache[0] != i:
            last = i == self.n - 1
            sealed = self._read(self.h.length + i * self.step, self.last if last else self.step)
            try:
                self._cache = (i, self.cipher.open(nonce(i, last), self.preamble, sealed))
            except InvalidTag as e:
                raise CipherError("TRUNCATED" if last else "DAMAGED", f"bloque {i + 1} de {self.n}") from e
        return self._cache[1]

    def _range(self, offset: int, length: int) -> Iterator[bytes]:
        end = offset + length
        while offset < end:
            i, o = divmod(offset, self.h.chunk)
            piece = self._block(i)[o:o + end - offset]
            if not piece:
                raise CipherError("DAMAGED")
            yield piece
            offset += len(piece)

    # ---- v2
    def _open_v2(self, got, keyfile, _mailbox, _legacy) -> None:
        h = self.h
        if h.keyfile and not keyfile:
            raise CipherError("KEYFILE_REQUIRED")
        if h.kdfs[0] not in got:
            raise CipherError("BAD_KEY")
        master, salt = got[h.kdfs[0]], keyfile if h.keyfile else h.kdfs[0].salt
        if not hmac.compare_digest(hmac256(hkdf(master, salt, b"CIPHER-v2/commit"), h.raw[:40]), h.mac):
            raise CipherError("BAD_KEY_OR_KEYFILE" if h.keyfile else "BAD_KEY")
        self.gcm = AESGCM(hkdf(master, salt, b"CIPHER-v2/enc"))
        mlen = struct.unpack("<I", self._read(72, 4))[0] if self.size >= 76 else 0
        if not TAG < mlen <= 65552 or 76 + mlen + TAG > self.size:
            raise CipherError("TRUNCATED")
        try:
            m = read_json(self.gcm.decrypt(self._n2(0, 2), self._read(76, mlen), h.raw))
        except (InvalidTag, ValueError) as e:
            raise CipherError("DAMAGED") from e
        self.start = 76 + mlen
        body = self.size - self.start
        self.n = -(-body // (h.chunk + TAG))
        size = body - self.n * TAG
        said, name, type_ = m.get("s"), m.get("n"), m.get("m")
        if isinstance(said, (int, float)) and not isinstance(said, bool) and said != size:
            raise CipherError("TRUNCATED")
        text = m.get("t") == "text"
        name = "" if text else well_formed(name) if name and isinstance(name, str) else "descifrado"
        self.entries = [Entry("note" if text else "", name, size, type_ if isinstance(type_, str) else "", moment(m.get("d")))]

    def _n2(self, i: int, flag: int) -> bytes:
        return self.h.iv + struct.pack(">I", i) + bytes([flag])

    def _stream_v2(self) -> Iterator[bytes]:
        step = self.h.chunk + TAG
        for i in range(self.n):
            last = i == self.n - 1
            try:
                yield self.gcm.decrypt(self._n2(i + 1, 1 if last else 0), self._read(self.start + i * step, step), self.h.raw)
            except InvalidTag as e:
                raise CipherError("TRUNCATED" if last else "DAMAGED", f"bloque {i + 1} de {self.n}") from e

    # ---- v1
    def _open_v1(self, got, _keyfile, _mailbox, legacy_text) -> None:
        if self.h.kdfs[0] not in got:
            raise CipherError("BAD_KEY")
        if self.size < 37 + TAG:
            raise CipherError("TRUNCATED")
        try:
            self.plain = AESGCM(got[self.h.kdfs[0]]).decrypt(self.h.iv, self._read(37, self.size - 37), None)
        except InvalidTag as e:
            raise CipherError("BAD_KEY") from e
        e = Entry("note", "", len(self.plain))
        if not legacy_text and len(self.plain) >= 2:
            n = struct.unpack_from("<H", self.plain)[0]
            if 0 < n <= len(self.plain) - 2:
                try:
                    e = Entry("", self.plain[2:2 + n].decode("utf-8"), len(self.plain) - 2 - n)
                    self.plain = self.plain[2 + n:]
                except UnicodeDecodeError:
                    pass
        self.entries = [e]

    # ---- común
    def read(self, e: Entry) -> Iterator[bytes]:
        if self.h.version == 3:
            return self._range(e.at, e.size)
        return self._stream_v2() if self.h.version == 2 else iter([self.plain])

    def data(self, e: Entry) -> bytes:
        return b"".join(self.read(e))

    def verify(self, progress: Progress = None) -> None:
        """Descifra todo sin guardar nada: comprueba que está entero y sin tocar."""
        if self.h.version != 3:
            for _ in self.read(self.entries[0]):
                pass
            return
        for i in range(self.n):
            b = self._block(i)
            if any(b[max(0, self.real - i * self.h.chunk):]):
                raise CipherError("DAMAGED", "relleno")
            if progress:
                progress(i + 1, self.n)

    def rekey(self, locks: list[Lock]) -> bytes:
        """Cabecera nueva con otras formas de abrirlo. Sustituye a los primeros h.length bytes."""
        if self.h.version != 3:
            raise CipherError("OLD", "Solo se puede cambiar la clave sin recifrar en el formato v3. Ábrelo y vuelve a cifrarlo.")
        return build_header(self.preamble, self.file_key, locks)


# --------------------------------------------------------------------------- #
# Mensajes de texto
# --------------------------------------------------------------------------- #
ARMOR = ("-----BEGIN CIPHER MESSAGE-----", "-----END CIPHER MESSAGE-----")


def armor(b: bytes) -> str:
    s = base64.b64encode(b).decode()
    return "\n".join([ARMOR[0], *(s[i:i + 64] for i in range(0, len(s), 64)), ARMOR[1]])


def from_base64(text: str) -> Optional[bytes]:
    s = re.sub(r"\s+", "", text).replace("-", "+").replace("_", "/").rstrip("=")
    try:
        return base64.b64decode(s + "=" * (-len(s) % 4), validate=True)
    except ValueError:
        return None


def find_message(text: str) -> Optional[bytes]:
    """El primer mensaje cifrado que haya en un texto: con BEGIN/END, en un enlace o en Base64 a secas."""
    a = text.find(ARMOR[0])
    if a >= 0:
        z = text.find(ARMOR[1], a)
        inner = text[a + len(ARMOR[0]): z if z >= 0 else None]
        b = from_base64(re.sub(r"^[>\s|]+", "", inner, flags=re.M))
    else:
        m = re.search(r"#m=([A-Za-z0-9_-]+)", text)
        b = from_base64(m.group(1) if m else text.strip())
    return b if b and b[:4] == MAGIC else None


# --------------------------------------------------------------------------- #
# Nombres de fichero seguros
# --------------------------------------------------------------------------- #
# U+200C y U+200D se respetan: forman parte de algunos emojis y no engañan a nadie
_HIDDEN = re.compile("[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]")
_RESERVED = re.compile(r"^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)", re.I)


def safe_part(part: str) -> str:
    """Un nombre recibido no puede salirse de la carpeta, ni disfrazar su extensión con caracteres invisibles."""
    part = part.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")
    part = re.sub(r"^\s+|[\s.]+$", "", re.sub(r'[<>:"|?*\\/]', "_", _HIDDEN.sub("", part)))
    if _RESERVED.match(part):
        part = "_" + part
    return shorten(part) or "sin nombre"


def shorten(name: str) -> str:
    """Si es demasiado largo para el disco, lo acorta sin perder la extensión."""
    def fits(n: str) -> bool:
        return len(n.encode("utf-16-le")) <= 480 and (os.name == "nt" or len(n.encode("utf-8")) <= 250)
    stem, ext = os.path.splitext(name)
    if len(ext) > 16:
        stem, ext = name, ""
    while not fits(stem + ext):
        stem = stem[:-1]
    return stem + ext


def safe_path(name: str) -> str:
    parts = [safe_part(p) for p in name.replace("\\", "/").split("/") if p not in ("", ".", "..")]
    return os.path.join(*parts) if parts else "sin nombre"


# --------------------------------------------------------------------------- #
# Órdenes
# --------------------------------------------------------------------------- #
def ask_password(args, confirm: bool = False, prompt: str = "Clave: ", env: str = "CIPHER_PASSWORD") -> str:
    path = getattr(args, "password_file", None) if env == "CIPHER_PASSWORD" else getattr(args, "new_password_file", None)
    if path:
        with open(path, encoding="utf-8") as f:
            return f.read().rstrip("\r\n")
    if env in os.environ:
        return os.environ[env]
    pw = getpass.getpass(prompt)
    if not pw:
        raise CipherError("EMPTY", "La clave no puede estar vacía.")
    if confirm and getpass.getpass("Repite la clave: ") != pw:
        raise CipherError("MISMATCH", "Las dos claves no coinciden.")
    return pw


def bar(text: str) -> Progress:
    t0 = time.monotonic()

    def show(done: int, total: int) -> None:
        if sys.stderr.isatty():
            speed = done / max(time.monotonic() - t0, 1e-6) / 1e6
            sys.stderr.write(f"\r{text[:40]:40s} {done * 100 // max(total, 1):3d} %  {speed:6.0f} MB/s" + ("\n" if done >= total else ""))
            sys.stderr.flush()
    return show


class atomic:
    """Escribe en un temporal de la misma carpeta y lo pone en su sitio solo si todo ha ido bien."""

    def __init__(self, path: str, force: bool = False) -> None:
        self.path = path
        if os.path.exists(path) and not force:
            raise CipherError("EXISTS", f"Ya existe {path}. Usa --force para sustituirlo.")

    def __enter__(self) -> BinaryIO:
        folder = os.path.dirname(os.path.abspath(self.path))
        os.makedirs(folder, exist_ok=True)
        fd, self.tmp = tempfile.mkstemp(prefix=".cipher-", dir=folder)
        self.f = os.fdopen(fd, "w+b")
        return self.f

    def __exit__(self, kind, *_) -> None:
        self.f.close()
        if kind:
            os.unlink(self.tmp)
        else:
            umask = os.umask(0)
            os.umask(umask)
            os.chmod(self.tmp, 0o666 & ~umask)
            os.replace(self.tmp, self.path)


def file_item(path: str, name: str) -> Item:
    st = os.stat(path)
    return Item(lambda: open(path, "rb"), st.st_size, name, type=mimetypes.guess_type(path)[0] or "", mtime=int(st.st_mtime * 1000))


def collect(path: str) -> list[Item]:
    """Un fichero, o una carpeta con todo lo que tenga dentro (sin seguir enlaces)."""
    base = os.path.basename(os.path.normpath(path))
    if not os.path.isdir(path):
        return [file_item(path, base)]
    out = []
    for folder, dirs, files in os.walk(path):
        dirs.sort()
        for n in sorted(files):
            p = os.path.join(folder, n)
            if stat.S_ISREG(os.lstat(p).st_mode):
                rel = os.path.relpath(p, path).replace(os.sep, "/")
                out.append(file_item(p, f"{base}/{rel}"))
    if not out:
        raise CipherError("EMPTY", f"La carpeta {path} no tiene ficheros.")
    return out


def make_locks(args, password: Optional[str], keyfile: Optional[bytes], recovery, mailboxes: list[str], params) -> tuple[list[Lock], str]:
    """`recovery`: si hace falta un código de recuperación, o el que hay que usar."""
    locks, code = [], ""
    if password is not None:
        kdf = Kdf(*params, os.urandom(16))
        locks.append(Lock(kdf.stretch(password), kdf, keyfile))
        if recovery:
            code, cheap = recovery if isinstance(recovery, str) else new_recovery_code(), Kdf(*RECOVERY_KDF, os.urandom(16))
            locks.append(Lock(cheap.stretch(code), cheap, recovery=True))
    for m in mailboxes:
        if os.path.exists(m):
            with open(m, encoding="utf-8") as f:
                m = f.read()
        public, name = read_mailbox_card(m)
        sys.stderr.write(f"Para el buzón de {name or 'alguien sin nombre'}\n")
        locks.append(Lock(mailbox=public))
    return locks, code


def show_code(code: str) -> None:
    if code:
        sys.stderr.write(f"\nCódigo de recuperación (apúntalo, no se volverá a mostrar):\n\n    {code}\n\n")


class Batch:
    """Varios ficheros, uno detrás de otro. Si alguno falla se sigue con los demás, y al final se dice cuáles."""

    def __init__(self, total: int, verb: str) -> None:
        self.total, self.verb, self.failed = total, verb, []

    def run(self, path: str, work: Callable[[], None]) -> bool:
        try:
            work()
            return True
        except (CipherError, OSError) as e:
            if self.total == 1 or getattr(e, "code", "") in ("EMPTY", "MISMATCH", "MAILBOX", "MEMORY"):
                raise
            self.failed.append((path, e))
            return False
        except Exception as e:  # algo que no se esperaba: que no deje a los demás sin mirar
            if self.total == 1:
                raise
            self.failed.append((path, CipherError("UNEXPECTED", f"Error inesperado ({type(e).__name__}).")))
            return False

    def end(self) -> None:
        if not self.failed:
            return
        first = self.failed[0][1]
        if len(self.failed) == self.total and all(getattr(e, "code", "") == "BAD_KEY" for _, e in self.failed):
            raise first
        lines = "".join(f"\n  {p}: {e.strerror if isinstance(e, OSError) else e}" for p, e in self.failed)
        raise CipherError("SOME", f"No se ha podido {self.verb} {len(self.failed)} de {self.total}:{lines}")


def cmd_encrypt(a) -> None:
    to, digest = a.to or [], keyfile_digest(a.keyfile, new=True)
    password = None if to and not a.also_password else ask_password(a, confirm=True)
    suite, params = LEVELS[a.level]
    if a.profile:
        params = {"standard": params, "max": LEVELS["maximo"][1], "compat": (KDF_PBKDF2, 600000, 0, 0)}[a.profile]
    locks, code = make_locks(a, password, digest, a.recovery, to, params)
    now = int(time.time() * 1000)
    jobs = [(a.output, a.paths)] if a.output else [(os.path.normpath(p) + ".enc", [p]) for p in a.paths]
    batch, done = Batch(len(jobs), "cifrar"), 0
    try:
        for target, paths in jobs:
            def work() -> None:
                items = [i for p in paths for i in collect(p)]
                with atomic(target, a.force) as f:
                    file_key = create(f, items, locks, suite, now, progress=bar(os.path.basename(target)))
                    if not a.no_verify:
                        check(f, file_key, locks)
                print(target)
            done += batch.run(target, work)
    finally:
        if done:  # aunque otro falle, el código de los que ya están hechos hay que saberlo
            show_code(code)
    batch.end()


def check(f: BinaryIO, file_key: bytes, locks: list[Lock]) -> None:
    """Vuelve a abrir lo recién escrito: cada clave tiene que llevar al contenido y cada bloque ser auténtico."""
    f.flush()
    Container(f, file_key=file_key).verify()
    f.seek(0)
    h = parse_header(f.read(65600))
    for lk, slot in zip(locks, h.slots):
        if lk.kdf:
            c = _slot_cipher(h.suite, slot, lk.master + (lk.keyfile or b""), h.id)
            if c.open(NONCE0, h.raw[:PREAMBLE], slot.wrapped) != file_key:
                raise CipherError("CHECK", "La comprobación final ha fallado: no se ha guardado nada.")


def load_mailbox(path: str, args) -> bytes:
    with open(path, "rb") as f:
        head = f.read()
    pw = os.environ.get("CIPHER_MAILBOX_PASSWORD") or ask_password(args, prompt="Clave del buzón: ")
    c = Container(io.BytesIO(head), pw)
    for e in c.entries:
        if e.kind == "mailbox":
            return c.data(e)[:32]
    raise CipherError("MAILBOX", f"{path} no es el fichero de un buzón.")


class Opener:
    """Pide las claves una sola vez aunque se abran muchos ficheros."""

    def __init__(self, args) -> None:
        self.args, self.pw, self.box, self.masters, self.moved = args, None, None, {}, {}
        self.named: dict[str, str] = {}  # .enc -> la ruta que le da el índice
        self.missing: list[str] = []  # lo que un índice dice que tendría que estar, y no está
        self.keyfile = keyfile_digest(getattr(args, "keyfile", None))

    def name(self, path: str, e: Entry) -> str:
        """Cómo se llama lo que hay en un .enc: lo que lleva escrito o, si después cambió de sitio, lo que diga el índice."""
        now, was = self.moved.get(os.path.normpath(path), ("", None))
        return now if was == (e.name, e.size, e.mtime) else e.name

    def __call__(self, f: BinaryIO, legacy_text: bool = False) -> Container:
        h = parse_header(f.read(65600))
        if getattr(self.args, "mailbox", None) and any(s.type == SLOT_MAILBOX for s in h.slots):
            self.box = self.box or load_mailbox(self.args.mailbox, self.args)
            return Container(f, mailbox=self.box)
        if h.version == 3 and not h.kdfs:
            raise CipherError("MAILBOX_REQUIRED")
        if self.pw is None:
            self.pw = ask_password(self.args)
        return Container(f, self.pw, self.keyfile, legacy_text=legacy_text, masters=self.masters)


INDEX = "indice.enc"  # el de la copia de una carpeta (docs/FORMATO.md)
LAST_INDEX = "indice anterior.enc"  # el de la vez anterior, por si el otro falta o está dañado


def sealed_in(paths: list[str], opener: Opener) -> list[str]:
    """Cambia cada carpeta por los .enc que tenga dentro: así se recupera una copia entera."""
    out = []
    for p in paths:
        if not os.path.isdir(p):
            out.append(p)
            continue
        found = sorted(os.path.join(d, n) for d, _, names in os.walk(p) for n in names if n.lower().endswith(".enc"))
        if not found:
            raise CipherError("EMPTY", f"{p} no tiene ningún .enc dentro.")
        index, last = os.path.join(p, INDEX), os.path.join(p, LAST_INDEX)
        good = os.path.isfile(index) and learn(index, opener)
        mine = os.path.normpath(last) in opener.named  # antes de la 2.7.1 un fichero podía llamarse así
        if good and not mine:
            found = [x for x in found if x != last]
        elif good:
            if os.path.isfile(last) and is_index(last, opener):  # y la 2.7.0 pudo escribir encima
                found = [x for x in found if x != last]
                opener.missing.append(opener.named[os.path.normpath(last)])
        elif os.path.isfile(last) and learn(last, opener, whole=False):
            sys.stderr.write(f"Se usa {last}, el de la vez anterior. Lo que hayas movido después sale donde estaba.\n")
        else:
            sys.stderr.write(f"{p} no tiene un índice que sirva. Cada fichero sale con el nombre y la carpeta que tenía al cifrarlo, "
                             "y no se puede saber si falta alguno.\n")
        out += found
    return out


def learn(index: str, opener: Opener, whole: bool = True) -> bool:
    """El índice de una copia guarda lo que sale de la clave: con eso se abren los demás sin repetir el cálculo, también
    si se ha escrito el código de recuperación o si se cortó un cambio de clave. Y dice dónde están ahora los ficheros
    que han cambiado de sitio o de nombre después de cifrarlos, porque su .enc lleva dentro la ruta que tenían. Con `whole`,
    apunta además lo que falta. Devuelve si ha servido."""
    try:
        with open(index, "rb") as f:
            c = opener(f)
            data = read_json(b"".join(c.data(e) for e in c.entries if e.kind == "backup"))
        for lk in data["locks"] + (data.get("before") or []):
            k = lk["kdf"]
            opener.masters[(Kdf(k["id"], k["p1"], k["p2"], k["p3"], bytes.fromhex(k["salt"])), 3)] = bytes.fromhex(lk["master"])
        for path, enc, size, mtime, *more in data["files"] + (data.get("old") or []):
            opener.named[os.path.normpath(os.path.join(os.path.dirname(index), enc))] = path
            if len(more) == 2:
                opener.moved[os.path.normpath(os.path.join(os.path.dirname(index), enc))] = path, (more[1], size, mtime)
        if whole:
            opener.missing += [path for path, enc, *_ in data["files"] if not os.path.isfile(os.path.join(os.path.dirname(index), enc))]
        return True
    except (CipherError, ValueError, KeyError, TypeError, AttributeError) as e:
        if getattr(e, "code", "") not in ("", "DAMAGED", "TRUNCATED", "HEADER", "NOT_CIPHER"):
            raise
        sys.stderr.write(f"{index} está dañado.\n")
        return False


def is_index(path: str, opener: Opener) -> bool:
    try:
        with open(path, "rb") as f:
            return any(e.kind == "backup" for e in opener(f).entries)
    except CipherError:
        return False


def whole_or_fail(batch: Batch, opener: Opener) -> None:
    """El final de trabajar con una copia: no basta con que se abra lo que hay, tiene que estar todo."""
    if opener.missing:
        n = len(opener.missing)
        lines = "".join(f"\n  {_HIDDEN.sub('?', p)}" for p in opener.missing)
        sys.stderr.write(f"{'Falta un fichero' if n == 1 else f'Faltan {n} ficheros'} que están en el índice. Si la nube no ha terminado de sincronizar, espera y repítelo:{lines}\n")
    batch.end()
    if opener.missing:
        raise CipherError("MISSING", "La copia no está completa.")


def older(paths: list[str], opener: Opener, batch: Batch) -> set[str]:
    """De los .enc de una copia, los que son versiones anteriores de otro: el bueno es el que se cifró más tarde."""
    latest: dict[str, tuple[int, str]] = {}
    old = set()
    for path in paths:
        def work() -> None:
            with open(path, "rb") as f:
                c = opener(f)
            if len(c.entries) != 1 or c.entries[0].kind:
                return
            name, this = opener.name(path, c.entries[0]), (c.created, path)
            if name in latest:
                old.add(min(this, latest[name])[1])
            latest[name] = max(this, latest.get(name, this))
        batch.run(path, work)
    return old


def dated(name: str, ms: int) -> str:
    """«Viaje/foto.jpg» pasa a ser «Viaje/foto (2026-12-30 23.35).jpg»."""
    stem, ext = os.path.splitext(name)
    return stem + (date(" (%Y-%m-%d %H.%M)", ms) or " (versión anterior)") + ext


def date(form: str, ms: int) -> str:
    try:
        return time.strftime(form, time.localtime(ms / 1000))
    except (OSError, OverflowError, ValueError):  # Windows no admite las de antes de 1970, y ninguno las del año 200.000
        return ""


def free_name(path: str) -> str:
    stem, ext = os.path.splitext(path)
    n = 2
    while os.path.exists(path):
        path, n = f"{stem} ({n}){ext}", n + 1
    return path


def cmd_decrypt(a) -> None:
    opener = Opener(a)
    whole = any(os.path.isdir(p) for p in a.paths)
    if whole and not a.output:
        raise CipherError("OUTPUT", "Di con -o en qué carpeta dejar lo que hay dentro.")
    paths = sealed_in(a.paths, opener)
    batch = Batch(len(paths), "abrir")
    old = older(paths, opener, batch) if whole else set()
    bad = {p for p, _ in batch.failed}
    there = 0
    single = a.output and len(paths) == 1 and not whole and not os.path.isdir(a.output) and not a.output.endswith(("/", os.sep))
    for path in paths:
        if path in bad:
            continue

        def work() -> None:
            nonlocal there
            with open(path, "rb") as f:
                c = opener(f)
                folder = a.output or os.path.dirname(os.path.abspath(path))
                for e in c.entries:
                    if e.kind == "backup":  # el índice de una copia: cada fichero lleva dentro su nombre y su carpeta
                        continue
                    if e.kind not in ("", "note"):
                        sys.stderr.write(f"{path} es la llave de un buzón: se usa con --mailbox, no hace falta sacarla.\n")
                        continue
                    name = safe_path(opener.name(path, e) or re.sub(r"(\.txt)?\.enc$", "", os.path.basename(path), flags=re.I) + ".txt")
                    target = a.output if single and len(c.entries) == 1 else os.path.join(folder, name)
                    if path in old:
                        target = free_name(os.path.join(folder, "Versiones anteriores", dated(name, e.mtime)))
                    elif whole and not a.force and same_file(target, c, e):  # de una recuperación que se quedó a medias
                        there += 1
                        continue
                    with atomic(target, a.force) as out:
                        done, show = 0, bar(os.path.basename(target))
                        for d in c.read(e):
                            out.write(d)
                            done += len(d)
                            show(done, e.size)
                    if e.mtime:
                        try:
                            os.utime(target, (time.time(), e.mtime / 1000))
                        except (OSError, OverflowError, ValueError):
                            pass
                    print(target)
        batch.run(path, work)
    if there:
        sys.stderr.write(f"{there} ya {'estaba' if there == 1 else 'estaban'}.\n")
    whole_or_fail(batch, opener)


def same_file(path: str, c: Container, e: Entry) -> bool:
    """¿Es lo mismo, byte a byte? El tamaño y la fecha no bastan: hay programas que cambian un fichero sin tocarle la fecha."""
    try:
        if not os.path.isfile(path) or os.path.getsize(path) != e.size:
            return False
        with open(path, "rb") as f:
            return all(f.read(len(d)) == d for d in c.read(e))
    except OSError:
        return False


def human(n: int) -> str:
    for u in ("B", "KB", "MB", "GB"):
        if n < 1024 or u == "GB":
            return f"{n:.0f} {u}" if u == "B" else f"{n:.1f} {u}".replace(".", ",")
        n /= 1024
    return ""


def cmd_list(a) -> None:
    opener = Opener(a)
    paths = sealed_in(a.paths, opener)
    batch = Batch(len(paths), "abrir")
    old = older(paths, opener, batch) if any(os.path.isdir(p) for p in a.paths) else set()
    bad = {p for p, _ in batch.failed}
    for path in paths:
        def work() -> None:
            with open(path, "rb") as f:
                c = opener(f)
            when = date(", cifrado el %d/%m/%Y a las %H:%M", c.created) if c.created else ""
            print(f"{path}: sello {c.h.seal}{when}{', versión anterior' if path in old else ''}")
            for e in c.entries:
                print(f"  {human(e.size):>10}  {_HIDDEN.sub('?', opener.name(path, e)) or {'backup': '(índice de una copia)', 'mailbox': '(llave de un buzón)'}.get(e.kind, '(texto)')}")
        if path not in bad:
            batch.run(path, work)
    whole_or_fail(batch, opener)


def cmd_verify(a) -> None:
    opener = Opener(a)
    paths = sealed_in(a.paths, opener)
    batch = Batch(len(paths), "abrir")
    for path in paths:
        def work() -> None:
            with open(path, "rb") as f:
                opener(f).verify(bar(os.path.basename(path)))
            print(f"{path}: entero y sin cambios")
        batch.run(path, work)
    whole_or_fail(batch, opener)


def in_copy(path: str) -> bool:
    """¿Está dentro de la copia de una carpeta?"""
    folder = os.path.dirname(os.path.abspath(path))
    while not os.path.isfile(os.path.join(folder, INDEX)):
        if folder == os.path.dirname(folder):
            return False
        folder = os.path.dirname(folder)
    return True


def cmd_rekey(a) -> None:
    opener = Opener(a)
    batch = Batch(len(a.paths), "cambiar")
    pw, code, locks, done = None, "", {}, 0
    try:
        for path in a.paths:
            def work() -> None:
                nonlocal pw, code
                if in_copy(path):  # el índice dejaría de abrir los demás
                    raise CipherError("COPY", "Es de la copia de una carpeta. Su clave se cambia entera desde la aplicación: «Copias», «Cambiar la clave».")
                # En este orden: al salir se cierra primero el original, y Windows ya deja sustituirlo
                with atomic(path, force=True) as out, open(path, "rb") as f:
                    c = opener(f)
                    if c.h.version != 3:
                        raise CipherError("OLD", f"Usa el formato v{c.h.version}. Ábrelo con decrypt y vuelve a cifrarlo.")
                    if any(s.keyfile for s in c.h.slots) and not a.new_keyfile:
                        sys.stderr.write(f"{path}: ya no hará falta el fichero llave. Para seguir pidiéndolo, usa --new-keyfile.\n")
                    if pw is None:
                        pw = ask_password(a, confirm=True, prompt="Clave nueva: ", env="CIPHER_NEW_PASSWORD")
                    level = a.level or ("maximo" if c.h.suite == SUITE_DOUBLE else "alto")  # el que ya tenía
                    if level not in locks:
                        locks[level], code = make_locks(a, pw, keyfile_digest(a.new_keyfile, new=True), code or a.recovery, [], LEVELS[level][1])
                    out.write(c.rekey(locks[level]))
                    f.seek(c.h.length)
                    for d in iter(lambda: f.read(1 << 20), b""):
                        out.write(d)
                print(f"{path}: clave cambiada")
            done += batch.run(path, work)
    finally:
        if done:
            show_code(code)
    batch.end()


def cmd_inspect(a) -> None:
    for path in a.paths:
        with open(path, "rb") as f:
            h = parse_header(f.read(65600))
        ways = []
        for s in h.slots:
            if s.type == SLOT_MAILBOX:
                ways.append("un buzón")
            else:
                ways.append(("el código de recuperación" if s.flags & IS_RECOVERY else "la clave") + (" y el fichero llave" if s.keyfile else ""))
        if h.version < 3:
            ways = ["la clave" + (" y el fichero llave" if h.keyfile else "")]
        extra = ", AES-256-GCM y ChaCha20-Poly1305" if h.suite == SUITE_DOUBLE else ", AES-256-GCM"
        print(f"{path}: formato v{h.version}, sello {h.seal}{extra}")
        for k in h.kdfs:
            print(f"  derivación: {k.describe()}")
        print("  se abre con: " + "; o con ".join(ways))


def cmd_text_encrypt(a) -> None:
    data = a.text.encode() if a.text is not None else sys.stdin.buffer.read()
    suite, params = LEVELS[a.level]
    to, digest = a.to or [], keyfile_digest(a.keyfile, new=True)
    locks, code = make_locks(a, None if to else ask_password(a, confirm=True), digest, a.recovery, to, params)
    out = io.BytesIO()
    create(out, [Item.of(data, kind="note")], locks, suite, int(time.time() * 1000))
    print(armor(out.getvalue()))
    show_code(code)


def cmd_text_decrypt(a) -> None:
    b = find_message(sys.stdin.read())
    if not b:
        raise CipherError("NOT_CIPHER")
    c = Opener(a)(io.BytesIO(b), legacy_text=True)
    for e in c.entries:
        if e.kind == "note":
            sys.stdout.buffer.write(c.data(e))
        else:
            sys.stderr.write(f"El mensaje lleva también el fichero {safe_path(e.name)}: guárdalo en un .enc y usa decrypt.\n")
    sys.stdout.flush()


APP_URL = "https://cipher-cifrado.github.io/cipher/"


def cmd_mailbox_new(a) -> None:
    name = _HIDDEN.sub("", well_formed(a.name)).strip()
    card_name(name)  # antes de pedir la clave
    pw = ask_password(a, confirm=True)
    seed = os.urandom(32)
    suite, params = LEVELS[a.level]
    locks, code = make_locks(a, pw, None, a.recovery, [], params)
    target = a.output or f"Buzón de {safe_part(name)}.enc"
    with atomic(target, a.force) as f:
        create(f, [Item.of(seed + name.encode("utf-8"), kind="mailbox")], locks, suite, int(time.time() * 1000))
    card = base64.urlsafe_b64encode(mailbox_card(XWing.public_key(seed), name)).decode().rstrip("=")
    sys.stderr.write(f"Guarda bien {target}: sin él y sin su clave no podrás abrir lo que te manden.\nReparte este enlace:\n\n")
    print(f"{APP_URL}#para={card}")
    show_code(code)


# argparse habla en inglés: estas son las frases que puede llegar a decir
ESPANOL = {
    "usage: ": "uso: ", "positional arguments": "argumentos", "options": "opciones",
    "show this help message and exit": "enseñar esta ayuda", "show program's version number and exit": "decir la versión",
    "the following arguments are required: %s": "falta: %s", "unrecognized arguments: %s": "no se entiende: %s",
    "expected one argument": "falta su valor", "expected at least one argument": "falta su valor",
    "invalid choice: %(value)r (choose from %(choices)s)": "%(value)r no vale: tiene que ser %(choices)s",
    "argument %(argument_name)s: %(message)s": "%(argument_name)s: %(message)s", "%(prog)s: error: %(message)s\n": "%(message)s\n",
}


def cmd_licenses(_a) -> None:
    if hasattr(sys, "_MEIPASS"):  # el ejecutable de Windows lleva dentro Python y alguna cosa más (tools/ejecutable.py)
        with open(os.path.join(sys._MEIPASS, "licencias.txt"), encoding="utf-8") as f:
            print(f.read())
    else:
        print((__doc__ or "").strip().splitlines()[-1] + "\nUsa cryptography, que se instala aparte: licencia Apache 2.0 o BSD. https://github.com/pyca/cryptography")


def is_sealed(path: str) -> bool:
    if not os.path.isfile(path):
        return False
    with open(path, "rb") as f:
        return f.read(4) == MAGIC


def own_window() -> bool:
    """¿Se ha abierto con doble clic en Windows? Entonces la ventana se cierra al terminar."""
    if not getattr(sys, "frozen", False) or os.name != "nt":
        return False
    import ctypes
    return 0 < ctypes.windll.kernel32.GetConsoleProcessList((ctypes.c_uint * 4)(), 4) <= 2 and sys.stdin.isatty()


def main(argv: Optional[list[str]] = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):  # en Linux un nombre puede llevar bytes que no son texto
            stream.reconfigure(errors="backslashreplace", **({} if stream.isatty() else {"encoding": "utf-8"}))
    try:
        code = run(list(sys.argv[1:] if argv is None else argv))
    except SystemExit as e:  # así termina argparse
        code = e.code if isinstance(e.code, int) else 0
    if own_window():
        input("\nPulsa Intro para cerrar.")
    return code


def run(argv: list[str]) -> int:
    argparse._ = lambda s: ESPANOL.get(s, s)
    ap = argparse.ArgumentParser(prog="cipher", description="Cifra y abre ficheros y mensajes de Cipher.",
                                 epilog="Ayuda de cada orden: cipher.py encrypt --help. Si solo se le dan ficheros, abre los que estén cifrados y cifra los demás.")
    ap.add_argument("--version", action="version", version=f"Cipher {VERSION} (formato v3)")
    sub = ap.add_subparsers(dest="cmd", required=True, metavar="orden")

    def order(name: str, alias: str, fn, text: str, paths: bool = True) -> argparse.ArgumentParser:
        p = sub.add_parser(name, aliases=[alias], help=text, description=text)
        if paths:
            p.add_argument("paths", nargs="+", metavar="ruta")
        p.set_defaults(fn=fn)
        return p

    def writing(p) -> None:
        p.add_argument("--level", choices=LEVELS, default="alto", help="alto (por defecto) o maximo: dos cifrados y más memoria")
        p.add_argument("--recovery", action="store_true", help="crear también un código de recuperación")
        p.add_argument("--password-file", help="leer la clave de un fichero")

    def reading(p) -> None:
        p.add_argument("--keyfile", help="fichero llave, si se cifró con uno")
        p.add_argument("--mailbox", help="fichero de tu buzón, si se cifró para él")
        p.add_argument("--password-file", help="leer la clave de un fichero")

    p = order("encrypt", "cifrar", cmd_encrypt, "Cifrar ficheros o carpetas. Con -o, todo junto en un solo .enc.")
    p.add_argument("-o", "--output")
    p.add_argument("-f", "--force", action="store_true", help="sustituir si ya existe")
    p.add_argument("--keyfile", help="exigir también este fichero para abrirlo")
    p.add_argument("--to", action="append", metavar="ENLACE", help="cifrar para un buzón: su enlace, o un fichero que lo contenga")
    p.add_argument("--also-password", action="store_true", help="con --to, poner también una clave tuya")
    p.add_argument("--no-verify", action="store_true", help="no volver a abrir el resultado para comprobarlo")
    p.add_argument("--profile", choices=("standard", "max", "compat"), help=argparse.SUPPRESS)  # de la versión anterior
    writing(p)
    p = order("decrypt", "abrir", cmd_decrypt, "Abrir ficheros .enc y sacar lo que llevan dentro.")
    p.add_argument("-o", "--output", help="carpeta de destino (o nombre, si solo hay un fichero)")
    p.add_argument("-f", "--force", action="store_true", help="sustituir si ya existe")
    reading(p)
    reading(order("list", "ver", cmd_list, "Enseñar qué hay dentro sin sacarlo."))
    reading(order("verify", "comprobar", cmd_verify, "Comprobar que un .enc está entero y sin cambios."))
    p = order("rekey", "cambiar-clave", cmd_rekey, "Cambiar la clave de un .enc sin volver a cifrarlo.")
    reading(p)
    p.add_argument("--level", choices=LEVELS, help=argparse.SUPPRESS)
    p.add_argument("--recovery", action="store_true", help="crear también un código de recuperación")
    p.add_argument("--new-keyfile", help="fichero llave para la clave nueva")
    p.add_argument("--new-password-file", help="leer la clave nueva de un fichero")
    order("inspect", "info", cmd_inspect, "Ver formato y formas de abrirlo. No pide la clave.")
    p = order("text-encrypt", "cifrar-texto", cmd_text_encrypt, "Cifrar un texto (de --text o de la entrada estándar).", paths=False)
    p.add_argument("--text")
    p.add_argument("--keyfile")
    p.add_argument("--to", action="append", metavar="ENLACE", help="cifrar para un buzón")
    writing(p)
    reading(order("text-decrypt", "abrir-texto", cmd_text_decrypt, "Abrir un mensaje pegado en la entrada estándar.", paths=False))
    order("licenses", "licencias", cmd_licenses, "Enseñar las licencias, también las de lo que lleva dentro.", paths=False)
    p = order("mailbox-new", "crear-buzon", cmd_mailbox_new, "Crear un buzón para que otras personas te cifren cosas.", paths=False)
    p.add_argument("name", metavar="nombre", help="el nombre que verán los demás")
    p.add_argument("-o", "--output")
    p.add_argument("-f", "--force", action="store_true")
    writing(p)

    if not argv:
        ap.print_help()
        return 0
    if argv[0] not in sub.choices and all(os.path.exists(x) for x in argv):  # solo ficheros: por ejemplo, soltados sobre el programa
        argv = ["decrypt" if all(is_sealed(x) for x in argv) else "encrypt", *argv]
    a = ap.parse_args(argv)
    try:
        a.fn(a)
        return 0
    except CipherError as e:
        sys.stderr.write(f"{e}" + (f" ({e.detail})" if e.detail and e.detail != str(e) else "") + "\n")
        return 3 if e.code == "MISSING" else 1
    except OSError as e:
        sys.stderr.write(f"{e.strerror}: {e.filename}\n")
        return 1
    except KeyboardInterrupt:
        sys.stderr.write("\nCancelado\n")
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
