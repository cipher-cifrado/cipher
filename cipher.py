#!/usr/bin/env python3
"""
CIPHER — implementación de referencia en Python (formato v2, lectura v1).

Compatible byte a byte con cipher.html. Sirve para:
  * descifrar tus .enc sin navegador (garantía de recuperación a largo plazo),
  * cifrar desde scripts o por lotes,
  * auditar el formato con una segunda implementación independiente.

Dependencias:  pip install cryptography argon2-cffi

Uso rápido:
  python3 cipher.py encrypt informe.pdf                 -> informe.pdf.enc
  python3 cipher.py decrypt informe.pdf.enc             -> informe.pdf
  python3 cipher.py encrypt informe.pdf --keyfile llave.jpg --profile max
  echo "secreto" | python3 cipher.py text-encrypt       -> bloque armado
  python3 cipher.py text-decrypt < mensaje.txt
  python3 cipher.py inspect informe.pdf.enc

La clave se pide por teclado (con confirmación al cifrar). Para scripts:
variable de entorno CIPHER_PASSWORD o --password-file RUTA.
"""

from __future__ import annotations

import argparse
import base64
import getpass
import hashlib
import hmac
import json
import os
import re
import struct
import sys
import tempfile
import time
import unicodedata
from dataclasses import dataclass
from typing import BinaryIO, Callable, Optional

try:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.exceptions import InvalidTag
    from argon2.low_level import Type as _A2Type, hash_secret_raw as _argon2_raw
except ImportError as _e:  # pragma: no cover
    sys.stderr.write("Faltan dependencias: pip install cryptography argon2-cffi\n")
    raise SystemExit(2) from _e

# --------------------------------------------------------------------------- #
# Constantes del formato
# --------------------------------------------------------------------------- #
MAGIC = b"BCPH"
V2 = 2
V2_HEADER_LEN = 72          # cabecera completa (incluye compromiso de 32 B)
V2_PRE_COMMIT = 40          # bytes de cabecera cubiertos por el HMAC de compromiso
KDF_PBKDF2 = 1
KDF_ARGON2ID = 2
FLAG_KEYFILE = 0x01
KNOWN_FLAGS = FLAG_KEYFILE
NONCE_META = 0x02
NONCE_LAST = 0x01
TAG = 16
MAX_META = 65536
INFO_ENC = b"CIPHER-v2/enc"
INFO_COMMIT = b"CIPHER-v2/commit"

PROFILES = {
    # RFC 9106, segunda recomendación (64 MiB, t=3, p=4)
    "standard": dict(kdf=KDF_ARGON2ID, p1=65536, p2=3, p3=4),
    "max": dict(kdf=KDF_ARGON2ID, p1=262144, p2=4, p3=4),
    # OWASP 2023 para PBKDF2-HMAC-SHA256
    "compat": dict(kdf=KDF_PBKDF2, p1=600000, p2=0, p3=0),
}

V1_HEADER_LEN = 37


class CipherError(Exception):
    def __init__(self, code: str, msg: str):
        super().__init__(msg)
        self.code = code


# --------------------------------------------------------------------------- #
# Cabecera
# --------------------------------------------------------------------------- #
@dataclass
class Header:
    version: int
    flags: int = 0
    kdf: int = 0
    p1: int = 0
    p2: int = 0
    p3: int = 0
    chunk_log2: int = 20
    salt: bytes = b""
    prefix: bytes = b""
    commit: bytes = b""
    raw: bytes = b""
    # solo v1
    iv: bytes = b""

    @property
    def chunk_size(self) -> int:
        return 1 << self.chunk_log2

    def describe(self) -> str:
        if self.version == 1:
            return f"CIPHER v1 · PBKDF2-SHA256 · {self.p1:,} iter. · AES-256-GCM (monobloque)"
        if self.kdf == KDF_ARGON2ID:
            k = f"Argon2id · {self.p1 // 1024} MiB · t={self.p2} · p={self.p3}"
        else:
            k = f"PBKDF2-SHA256 · {self.p1:,} iter."
        kf = " · requiere fichero llave" if self.flags & FLAG_KEYFILE else ""
        return f"CIPHER v2 · {k} · bloques de {self.chunk_size // 1024} KiB{kf}"


def build_header(kdf: int, p1: int, p2: int, p3: int, flags: int, chunk_log2: int,
                 salt: bytes, prefix: bytes) -> bytearray:
    h = bytearray(V2_HEADER_LEN)
    h[0:4] = MAGIC
    h[4] = V2
    h[5] = flags
    h[6] = kdf
    struct.pack_into("<II", h, 7, p1, p2)
    h[15] = p3
    h[16] = chunk_log2
    h[17:33] = salt
    h[33:40] = prefix
    return h


def parse_header(b: bytes) -> Header:
    if len(b) < 5 or b[0:4] != MAGIC:
        raise CipherError("NOT_CIPHER", "No es un blob CIPHER (cabecera ausente).")
    ver = b[4]
    if ver == 1:
        if len(b) < V1_HEADER_LEN + TAG:
            raise CipherError("CORRUPT", "Blob v1 demasiado corto.")
        it = struct.unpack_from("<I", b, 5)[0]
        if not 1000 <= it <= 10_000_000:
            raise CipherError("BAD_PARAMS", "Parámetros KDF inválidos.")
        return Header(version=1, kdf=KDF_PBKDF2, p1=it, salt=bytes(b[9:25]), iv=bytes(b[25:37]))
    if ver != V2:
        raise CipherError("VERSION", f"Versión no soportada: v{ver}.")
    if len(b) < V2_HEADER_LEN:
        raise CipherError("CORRUPT", "Cabecera v2 truncada.")
    flags, kdf = b[5], b[6]
    p1, p2 = struct.unpack_from("<II", b, 7)
    p3, cl = b[15], b[16]
    if flags & ~KNOWN_FLAGS:
        raise CipherError("BAD_PARAMS", "Flags desconocidos en la cabecera.")
    if kdf == KDF_ARGON2ID:
        if not (8192 <= p1 <= 1048576 and 1 <= p2 <= 20 and 1 <= p3 <= 16):
            raise CipherError("BAD_PARAMS", "Parámetros Argon2id fuera de rango.")
    elif kdf == KDF_PBKDF2:
        if not (100_000 <= p1 <= 10_000_000 and p2 == 0 and p3 == 0):
            raise CipherError("BAD_PARAMS", "Parámetros PBKDF2 fuera de rango.")
    else:
        raise CipherError("BAD_PARAMS", f"KDF desconocido ({kdf}).")
    if not 12 <= cl <= 24:
        raise CipherError("BAD_PARAMS", "Tamaño de bloque fuera de rango.")
    return Header(version=2, flags=flags, kdf=kdf, p1=p1, p2=p2, p3=p3, chunk_log2=cl,
                  salt=bytes(b[17:33]), prefix=bytes(b[33:40]), commit=bytes(b[40:72]),
                  raw=bytes(b[0:72]))


# --------------------------------------------------------------------------- #
# Derivación de claves
# --------------------------------------------------------------------------- #
def norm_password(pw: str) -> bytes:
    return unicodedata.normalize("NFC", pw).encode("utf-8")


def run_kdf(kdf: int, p1: int, p2: int, p3: int, pw: bytes, salt: bytes) -> bytes:
    if kdf == KDF_ARGON2ID:
        return _argon2_raw(pw, salt, time_cost=p2, memory_cost=p1, parallelism=p3,
                           hash_len=32, type=_A2Type.ID)
    return hashlib.pbkdf2_hmac("sha256", pw, salt, p1, 32)


def subkeys(ikm: bytes, salt: bytes, keyfile_digest: Optional[bytes]) -> tuple[bytes, bytes]:
    hsalt = keyfile_digest if keyfile_digest is not None else salt

    def hk(info: bytes) -> bytes:
        return HKDF(algorithm=hashes.SHA256(), length=32, salt=hsalt, info=info).derive(ikm)

    return hk(INFO_ENC), hk(INFO_COMMIT)


def keyfile_digest(path: Optional[str]) -> Optional[bytes]:
    if not path:
        return None
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for blk in iter(lambda: f.read(1 << 20), b""):
            h.update(blk)
    return h.digest()


def nonce(prefix: bytes, counter: int, flag: int) -> bytes:
    return prefix + struct.pack(">I", counter) + bytes([flag])


# --------------------------------------------------------------------------- #
# Cifrado / descifrado v2 en streaming
# --------------------------------------------------------------------------- #
Progress = Optional[Callable[[int, int], None]]


def encrypt_stream(src: BinaryIO, size: int, dst: BinaryIO, password: str, meta: dict,
                   kf_digest: Optional[bytes] = None, profile: str = "standard",
                   chunk_log2: int = 20, progress: Progress = None,
                   _salt: Optional[bytes] = None, _prefix: Optional[bytes] = None) -> None:
    prof = PROFILES[profile]
    salt = _salt or os.urandom(16)
    prefix = _prefix or os.urandom(7)
    flags = FLAG_KEYFILE if kf_digest is not None else 0
    h = build_header(prof["kdf"], prof["p1"], prof["p2"], prof["p3"], flags, chunk_log2, salt, prefix)
    ikm = run_kdf(prof["kdf"], prof["p1"], prof["p2"], prof["p3"], norm_password(password), salt)
    k_enc, k_commit = subkeys(ikm, salt, kf_digest)
    h[40:72] = hmac.new(k_commit, bytes(h[0:40]), hashlib.sha256).digest()
    aad = bytes(h)
    g = AESGCM(k_enc)
    dst.write(aad)

    meta = dict(meta)
    meta["s"] = size
    mct = g.encrypt(nonce(prefix, 0, NONCE_META),
                    json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode(), aad)
    dst.write(struct.pack("<I", len(mct)) + mct)

    cs = 1 << chunk_log2
    n = max(1, -(-size // cs))
    done = 0
    for i in range(n):
        want = min(cs, size - done)
        pt = _read_exact(src, want)
        dst.write(g.encrypt(nonce(prefix, i + 1, NONCE_LAST if i == n - 1 else 0), pt, aad))
        done += len(pt)
        if progress:
            progress(done, size)


def decrypt_stream(src: BinaryIO, size: int, dst: BinaryIO, password: str,
                   kf_digest: Optional[bytes] = None, progress: Progress = None) -> dict:
    head = src.read(min(size, V2_HEADER_LEN))
    h = parse_header(head)
    if h.version == 1:
        rest = src.read()
        meta = _decrypt_v1(head + rest, password)
        dst.write(meta.pop("_data"))
        return meta
    if h.flags & FLAG_KEYFILE and kf_digest is None:
        raise CipherError("KEYFILE_REQUIRED", "Este blob se cifró con fichero llave: indícalo con --keyfile.")
    ikm = run_kdf(h.kdf, h.p1, h.p2, h.p3, norm_password(password), h.salt)
    k_enc, k_commit = subkeys(ikm, h.salt, kf_digest if h.flags & FLAG_KEYFILE else None)
    expect = hmac.new(k_commit, h.raw[0:40], hashlib.sha256).digest()
    if not hmac.compare_digest(expect, h.commit):
        raise CipherError("BAD_KEY", "Clave o fichero llave incorrectos (o cabecera manipulada).")
    g = AESGCM(k_enc)
    aad = h.raw

    if size < V2_HEADER_LEN + 4:
        raise CipherError("CORRUPT", "Blob truncado.")
    mlen = struct.unpack("<I", _read_exact(src, 4))[0]
    if not TAG < mlen <= MAX_META + TAG or V2_HEADER_LEN + 4 + mlen > size:
        raise CipherError("CORRUPT", "Bloque de metadatos inválido.")
    try:
        meta = json.loads(g.decrypt(nonce(h.prefix, 0, NONCE_META), _read_exact(src, mlen), aad))
    except (InvalidTag, ValueError) as e:
        raise CipherError("CORRUPT", "Metadatos alterados o corruptos.") from e

    body = size - V2_HEADER_LEN - 4 - mlen
    cs = h.chunk_size + TAG
    if body < TAG:
        raise CipherError("CORRUPT", "Blob truncado (falta el bloque final).")
    n = -(-body // cs)
    done_ct, done_pt = 0, 0
    for i in range(n):
        ln = min(cs, body - done_ct)
        if ln < TAG:
            raise CipherError("CORRUPT", "Bloque final truncado.")
        try:
            pt = g.decrypt(nonce(h.prefix, i + 1, NONCE_LAST if i == n - 1 else 0),
                           _read_exact(src, ln), aad)
        except InvalidTag as e:
            raise CipherError("CORRUPT", f"Bloque {i + 1}/{n} alterado, reordenado o truncado.") from e
        dst.write(pt)
        done_ct += ln
        done_pt += len(pt)
        if progress:
            progress(done_ct, body)
    if "s" in meta and meta["s"] != done_pt:
        raise CipherError("CORRUPT", "El tamaño descifrado no coincide con los metadatos.")
    meta["version"] = 2
    meta["header"] = h
    return meta


def _decrypt_v1(blob: bytes, password: str) -> dict:
    h = parse_header(blob)
    key = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), h.salt, h.p1, 32)
    try:
        pt = AESGCM(key).decrypt(h.iv, blob[V1_HEADER_LEN:], None)
    except InvalidTag as e:
        raise CipherError("BAD_KEY", "Descifrado v1 fallido: clave incorrecta o datos alterados.") from e
    return {"version": 1, "header": h, "_data": pt}


def _read_exact(f: BinaryIO, n: int) -> bytes:
    buf = f.read(n)
    if len(buf) != n:
        raise CipherError("CORRUPT", "Fin de fichero inesperado.")
    return buf


# --------------------------------------------------------------------------- #
# Utilidades de texto (armadura) y nombres
# --------------------------------------------------------------------------- #
ARMOR_BEGIN = "-----BEGIN CIPHER MESSAGE-----"
ARMOR_END = "-----END CIPHER MESSAGE-----"


def armor(data: bytes) -> str:
    b = base64.b64encode(data).decode()
    return "\n".join([ARMOR_BEGIN] + [b[i:i + 64] for i in range(0, len(b), 64)] + [ARMOR_END])


def dearmor(s: str) -> bytes:
    s = re.sub(r"-----[A-Z ]+-----", "", s)
    s = re.sub(r"\s+", "", s)
    try:
        return base64.b64decode(s, validate=True)
    except ValueError as e:
        raise CipherError("NOT_CIPHER", "El texto no es Base64 válido.") from e


def safe_name(name: str) -> str:
    """Nombre de fichero seguro: sin rutas, sin caracteres de control."""
    name = name.replace("\\", "/").split("/")[-1]
    name = re.sub(r'[\x00-\x1f\x7f<>:"|?*]', "_", name).strip(" .")
    return name[:200] or "descifrado.bin"


def unpack_v1_file(pt: bytes) -> tuple[str, bytes]:
    if len(pt) < 2:
        raise CipherError("CORRUPT", "Payload v1 corrupto.")
    n = struct.unpack_from("<H", pt, 0)[0]
    if len(pt) < 2 + n:
        raise CipherError("CORRUPT", "Payload v1 corrupto.")
    return pt[2:2 + n].decode("utf-8", "replace"), pt[2 + n:]


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def _get_password(args, confirm: bool) -> str:
    if getattr(args, "password_file", None):
        with open(args.password_file, encoding="utf-8") as f:
            return f.read().rstrip("\r\n")
    env = os.environ.get("CIPHER_PASSWORD")
    if env is not None:
        return env
    pw = getpass.getpass("Clave: ")
    if confirm:
        if getpass.getpass("Repite la clave: ") != pw:
            raise CipherError("MISMATCH", "Las claves no coinciden.")
    if not pw:
        raise CipherError("EMPTY", "La clave no puede estar vacía.")
    return pw


def _bar(prefix: str) -> Callable[[int, int], None]:
    t0 = time.monotonic()

    def cb(done: int, total: int) -> None:
        if not sys.stderr.isatty():
            return
        pct = 100 if total == 0 else done * 100 // total
        mbps = done / max(time.monotonic() - t0, 1e-6) / 1e6
        sys.stderr.write(f"\r{prefix} {pct:3d}%  {mbps:6.1f} MB/s")
        if done >= total:
            sys.stderr.write("\n")
        sys.stderr.flush()
    return cb


def _atomic_writer(final_path: str):
    d = os.path.dirname(os.path.abspath(final_path)) or "."
    fd, tmp = tempfile.mkstemp(prefix=".cipher-", dir=d)
    return os.fdopen(fd, "wb"), tmp


def cmd_encrypt(args) -> None:
    pw = _get_password(args, confirm=True)
    kf = keyfile_digest(args.keyfile)
    for path in args.files:
        st = os.stat(path)
        out = args.output if (args.output and len(args.files) == 1) else path + ".enc"
        meta = {"t": "file", "n": os.path.basename(path), "d": int(st.st_mtime * 1000)}
        f, tmp = _atomic_writer(out)
        try:
            with open(path, "rb") as src, f:
                encrypt_stream(src, st.st_size, f, pw, meta, kf, args.profile, progress=_bar(os.path.basename(path)))
            os.replace(tmp, out)
        except BaseException:
            os.unlink(tmp)
            raise
        print(out)


def cmd_decrypt(args) -> None:
    pw = _get_password(args, confirm=False)
    kf = keyfile_digest(args.keyfile)
    for path in args.files:
        size = os.path.getsize(path)
        d = os.path.dirname(os.path.abspath(path))
        f, tmp = _atomic_writer(os.path.join(d, "x"))
        try:
            with open(path, "rb") as src, f:
                meta = decrypt_stream(src, size, f, pw, kf, progress=_bar(os.path.basename(path)))
            if meta["version"] == 1:
                with open(tmp, "rb") as r:
                    name, content = unpack_v1_file(r.read())
                with open(tmp, "wb") as w:
                    w.write(content)
            else:
                name = meta.get("n") or (os.path.basename(path)[:-4] if path.endswith(".enc") else "descifrado.txt")
            out = args.output if (args.output and len(args.files) == 1) else os.path.join(d, safe_name(name))
            if os.path.exists(out) and not args.force:
                raise CipherError("EXISTS", f"{out} ya existe (usa --force para sobrescribir).")
            os.replace(tmp, out)
            if meta.get("d"):
                try:
                    os.utime(out, (time.time(), meta["d"] / 1000))
                except OSError:
                    pass
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
        print(out)


def cmd_text_encrypt(args) -> None:
    import io
    data = sys.stdin.buffer.read() if args.text is None else args.text.encode()
    pw = _get_password(args, confirm=True)
    out = io.BytesIO()
    encrypt_stream(io.BytesIO(data), len(data), out, pw, {"t": "text"}, keyfile_digest(args.keyfile), args.profile)
    print(armor(out.getvalue()))


def cmd_text_decrypt(args) -> None:
    import io
    blob = dearmor(sys.stdin.read())
    pw = _get_password(args, confirm=False)
    out = io.BytesIO()
    meta = decrypt_stream(io.BytesIO(blob), len(blob), out, pw, keyfile_digest(args.keyfile))
    sys.stdout.write(out.getvalue().decode("utf-8"))


def cmd_inspect(args) -> None:
    for path in args.files:
        with open(path, "rb") as f:
            head = f.read(V2_HEADER_LEN)
        try:
            print(f"{path}: {parse_header(head).describe()}")
        except CipherError as e:
            print(f"{path}: {e}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="cipher", description="CIPHER v2 — AES-256-GCM + Argon2id")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p, enc: bool):
        p.add_argument("--keyfile", help="fichero llave (segundo factor)")
        p.add_argument("--password-file", help="leer la clave de un fichero")
        if enc:
            p.add_argument("--profile", choices=PROFILES, default="standard")

    p = sub.add_parser("encrypt", help="cifrar ficheros")
    p.add_argument("files", nargs="+"); p.add_argument("-o", "--output"); common(p, True)
    p.set_defaults(fn=cmd_encrypt)
    p = sub.add_parser("decrypt", help="descifrar ficheros .enc (v1 y v2)")
    p.add_argument("files", nargs="+"); p.add_argument("-o", "--output")
    p.add_argument("-f", "--force", action="store_true"); common(p, False)
    p.set_defaults(fn=cmd_decrypt)
    p = sub.add_parser("text-encrypt", help="cifrar texto (stdin o --text) a bloque armado")
    p.add_argument("--text"); common(p, True); p.set_defaults(fn=cmd_text_encrypt)
    p = sub.add_parser("text-decrypt", help="descifrar bloque armado desde stdin")
    common(p, False); p.set_defaults(fn=cmd_text_decrypt)
    p = sub.add_parser("inspect", help="mostrar parámetros de la cabecera")
    p.add_argument("files", nargs="+"); p.set_defaults(fn=cmd_inspect)

    args = ap.parse_args(argv)
    try:
        args.fn(args)
        return 0
    except CipherError as e:
        sys.stderr.write(f"error: {e}\n")
        return 1
    except KeyboardInterrupt:
        sys.stderr.write("\ncancelado\n")
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
