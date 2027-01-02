#!/usr/bin/env python3
"""Comprueba el formato con dos implementaciones: el motor de la aplicación (en Node) y cipher.py.

Lo que cifra una lo tiene que abrir la otra, con todas las combinaciones; y ningún fichero alterado
puede dar un contenido distinto del original.

  python3 tests/test_cruzado.py            (necesita Node y la biblioteca cryptography)
"""
import base64
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.dirname(AQUI), AQUI]
import antiguos  # noqa: E402
import cipher as C  # noqa: E402

FAST = (C.KDF_ARGON2ID, 8192, 1, 1)
PW = "Clave de prueba · ñandú 2026"
fallos = []


def ok(name: str, cond: bool, extra: str = "") -> None:
    print(("bien   " if cond else "FALLO  ") + name + (f"   {extra}" if extra and not cond else ""))
    if not cond:
        fallos.append(name)


def js(*orders, sin_nativo: bool = False) -> list:
    r = subprocess.run(["node", os.path.join(AQUI, "motor.mjs")] + (["--sin-nativo"] if sin_nativo else []),
                       input=json.dumps(orders), capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(r.stderr)
    return json.loads(r.stdout)


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def lock(pw: str, params=FAST, salt=None, **kw) -> C.Lock:
    k = C.Kdf(*params, salt or os.urandom(16))
    return C.Lock(k.stretch(pw), k, **kw)


def error(fn) -> str:
    try:
        fn()
        return ""
    except C.CipherError as e:
        return e.code


def main() -> int:
    t0 = time.time()
    tmp = tempfile.mkdtemp(prefix="cipher-")
    T = lambda n: os.path.join(tmp, n)
    put = lambda n, b: (open(T(n), "wb").write(b), T(n))[1]
    chunk = 1 << 16
    kf = put("llave", os.urandom(3000))
    kd = C.keyfile_digest(kf)

    # ---------------------------------------------------------------- Python cifra, JavaScript abre
    jobs, want = [], []
    for suite in (1, 2):
        for size in (0, 1, 91, chunk - 200, chunk - 1, chunk, chunk + 1, 3 * chunk + 77, 9 * chunk):
            data = os.urandom(size)
            out = io.BytesIO()
            C.create(out, [C.Item.of(data, name="carpeta/dato ñ.bin", type="image/png", mtime=1700000000123)], [lock(PW)], suite, 1234567890123, 16)
            jobs.append({"do": "open", "path": put(f"p{suite}-{size}", out.getvalue()), "password": PW, "blob": size % 2 == 0})
            want.append(sha(data))
    for native in (False, True):
        r = js(*jobs, sin_nativo=native)
        bad = [x for x, w in zip(r, want) if "error" in x or x["files"][0]["sha"] != w or x["files"][0]["name"] != "carpeta/dato ñ.bin" or x["files"][0]["mtime"] != 1700000000123 or x["created"] != 1234567890123]
        ok(f"Python -> aplicación, 18 tamaños y niveles{' (sin criptografía nativa)' if native else ''}", not bad, str(bad[:2]))

    # ---------------------------------------------------------------- JavaScript cifra, Python abre
    names = [("nota", None), ("uno.txt", 0), ("dos/tres 𝒳.bin", 1), ("cuatro.dat", 2 * chunk), ("cinco", 5 * chunk + 9)]
    contents = {n: os.urandom(s) for n, s in names if s is not None}
    entries = [{"kind": "note", "text": "Una nota con eñes ☕\ny dos líneas"}] + [{"name": n, "path": put(f"e{i}", contents[n]), "mtime": 1600000000000 + i} for i, n in enumerate(contents)]
    code = C.new_recovery_code()
    jobs = []
    for suite in (1, 2):
        for native in (False, True):
            jobs.append((suite, native, js({"do": "create", "entries": entries, "suite": suite, "chunkLog2": 16, "created": 42, "out": T(f"j{suite}{native}"),
                                            "locks": [{"password": PW, "keyfile": kf}, {"password": code, "recovery": True}]}, sin_nativo=native)[0]))
    for suite, native, r in jobs:
        f = open(T(f"j{suite}{native}"), "rb")
        good = "error" not in r and r["size"] == r["real"]
        for how in ({"password": PW, "keyfile": kd}, {"password": code}, {"password": code.lower().replace("-", " ")}):
            c = C.Container(f, **how)
            c.verify()
            got = {e.name: c.data(e) for e in c.entries if not e.kind}
            good &= got == contents and c.data(c.entries[0]).decode() == entries[0]["text"] and c.created == 42 and c.entries[2].mtime == 1600000000001
        ok(f"aplicación -> Python, nivel {suite}, paquete con nota, fichero llave y código{' (sin nativa)' if native else ''}", good, str(r))
        ok("   sin el fichero llave lo pide", error(lambda: C.Container(f, PW)) == "KEYFILE_REQUIRED")
        ok("   con otro fichero llave no abre", error(lambda: C.Container(f, PW, os.urandom(32))) == "BAD_KEY_OR_KEYFILE")
    r = js({"do": "open", "path": T("j1False"), "password": PW}, {"do": "open", "path": T("j1False"), "password": PW + " ", "keyfile": kf},
           {"do": "open", "path": T("j1False"), "password": code.replace("0", "o").replace("1", "l").lower()}, {"do": "inspect", "path": T("j1False")})
    ok("la aplicación distingue los mismos casos", [r[0].get("error"), r[1].get("error"), r[2].get("openedWith")] == ["KEYFILE_REQUIRED", "BAD_KEY_OR_KEYFILE", "recovery"], str(r))
    ok("y sabe lo que hará falta sin tener la clave", r[3]["keyfile"] == "a veces" and r[3]["recovery"] and r[3]["kdfs"] == 2, str(r[3]))

    # ---------------------------------------------------------------- niveles reales
    data = os.urandom(200000)
    for level in C.LEVELS:
        r = js({"do": "create", "entries": [{"name": "a", "path": put("real", data)}], "suite": C.LEVELS[level][0], "locks": [{"password": PW, "level": level}], "out": T(level)})[0]
        with open(T(level), "rb") as f:
            c = C.Container(f, PW)
            ok(f"nivel {level} con su derivación de verdad", c.data(c.entries[0]) == data and (c.h.kdfs[0].id, c.h.kdfs[0].p1, c.h.kdfs[0].p2, c.h.kdfs[0].p3) == C.LEVELS[level][1], str(r))

    # ---------------------------------------------------------------- cambiar la clave
    js({"do": "rekey", "path": T("alto"), "password": PW, "locks": [{"password": "otra"}], "out": T("alto2")})
    with open(T("alto2"), "rb") as f:
        c = C.Container(f, "otra")
        ok("la aplicación cambia la clave sin tocar el contenido", c.data(c.entries[0]) == data and error(lambda: C.Container(f, PW)) == "BAD_KEY")
        ok("   y el resto del fichero es idéntico", open(T("alto2"), "rb").read()[c.h.length:] == open(T("alto"), "rb").read()[C.parse_header(open(T("alto"), "rb").read()).length:])
        head = c.rekey([lock("tercera"), lock("cuarta", recovery=True)])
        put("alto3", head + open(T("alto2"), "rb").read()[c.h.length:])
    r = js({"do": "open", "path": T("alto3"), "password": "tercera"}, {"do": "open", "path": T("alto3"), "password": "cuarta"}, {"do": "open", "path": T("alto3"), "password": "otra"})
    ok("cipher.py cambia la clave y la aplicación lo abre (dos sales distintas)", r[0]["files"][0]["sha"] == sha(data) == r[1]["files"][0]["sha"] and r[2].get("error") == "BAD_KEY", str(r))

    # ---------------------------------------------------------------- buzones
    box = js({"do": "mailbox", "name": "Buzón de Iñaki"})[0]
    public, name = C.read_mailbox_card("https://ejemplo/cipher/#para=" + box["card"])
    seed = bytes.fromhex(box["seed"])
    ok("buzón: misma llave pública en las dos implementaciones", name == "Buzón de Iñaki" and C.XWing.public_key(seed) == public)
    for suite in (1, 2):
        out = io.BytesIO()
        C.create(out, [C.Item.of(b"para Inaki", name="x")], [C.Lock(mailbox=public), lock(PW)], suite, 0, 16)
        r = js({"do": "open", "path": put("buz", out.getvalue()), "seed": box["seed"]}, {"do": "open", "path": T("buz"), "seed": "00" * 32}, {"do": "open", "path": T("buz"), "password": PW})
        ok(f"buzón: Python -> aplicación, nivel {suite}", r[0].get("openedWith") == "mailbox" and r[0]["files"][0]["sha"] == sha(b"para Inaki") and r[1].get("error") == "BAD_MAILBOX" and r[2].get("openedWith") == "password", str(r))
        r = js({"do": "create", "entries": [{"kind": "note", "text": "hola"}], "suite": suite, "locks": [{"card": box["card"]}], "out": T("buz2")}, sin_nativo=suite == 2)
        with open(T("buz2"), "rb") as f:
            c = C.Container(f, mailbox=seed)
            ok(f"buzón: aplicación -> Python, nivel {suite}", c.data(c.entries[0]) == b"hola" and error(lambda: C.Container(f, PW)) == "MAILBOX_REQUIRED" and error(lambda: C.Container(f, mailbox=os.urandom(32))) == "BAD_MAILBOX", str(r))

    # ---------------------------------------------------------------- formatos anteriores
    big = os.urandom(30000)
    jobs, want = [], []
    for i, (blob, extra, exp) in enumerate([
        (antiguos.v1("ñ v1", b"contenido", "viejo ñ.txt"), {"password": "ñ v1"}, ("viejo ñ.txt", b"contenido")),
        (antiguos.v1("ñ v1", "un texto ✓".encode()), {"password": "ñ v1", "legacyText": True}, ("", "un texto ✓".encode())),
        (antiguos.v2("ñ v2", big, "grande.bin"), {"password": "ñ v2"}, ("grande.bin", big)),
        (antiguos.v2("ñ v2", b"", "vacio"), {"password": "n\u0303 v2"}, ("vacio", b"")),
        (antiguos.v2("ñ v2", b"hola"), {"password": "ñ v2"}, ("", b"hola")),
        (antiguos.v2("x", big[:4096], "justo", kd), {"password": "x", "keyfile": kf}, ("justo", big[:4096])),
        # una clave de v2 con pinta de código de recuperación tiene que seguir tal cual
        (antiguos.v2(code.lower(), b"ojo", "ojo"), {"password": code.lower()}, ("ojo", b"ojo")),
    ]):
        jobs.append({"do": "open", "path": put(f"old{i}", blob), **extra})
        want.append(exp)
        with open(T(f"old{i}"), "rb") as f:
            c = C.Container(f, extra["password"], kd if "keyfile" in extra else None, legacy_text=extra.get("legacyText", False))
            ok(f"formato antiguo {i + 1} con cipher.py", (c.entries[0].name, c.data(c.entries[0])) == exp)
    for native in (False, True):
        r = js(*jobs, sin_nativo=native)
        ok(f"formatos antiguos con la aplicación{' (sin nativa)' if native else ''}", all("error" not in x and (x["files"][0]["name"], x["files"][0]["sha"]) == (n, sha(d)) for x, (n, d) in zip(r, want)), str(r)[:400])
    m = json.load(open(os.path.join(AQUI, "muestras", "muestras.json"), encoding="utf-8"))
    for name, x in m["muestras"].items():
        path = os.path.join(AQUI, "muestras", name)
        if name.endswith(".txt"):
            path = put("msg", C.find_message(open(path, encoding="utf-8").read()))
        key = os.path.join(AQUI, "muestras", x["llave"]) if "llave" in x else None
        exp = sha(x["texto"].encode()) if "texto" in x else x["sha256"]
        r = js({"do": "open", "path": path, "password": m["clave"], **({"keyfile": key} if key else {})})[0]
        with open(path, "rb") as f:
            c = C.Container(f, m["clave"], C.keyfile_digest(key))
            ok(f"muestra real de Cipher 1.0.1: {name}", "error" not in r and r["files"][0]["sha"] == exp == sha(c.data(c.entries[0])) and r["files"][0]["name"] == x.get("nombre", ""), str(r))

    # ---------------------------------------------------------------- alteraciones
    out = io.BytesIO()
    C.create(out, [C.Item.of(b"nota corta", kind="note"), C.Item.of(b"x" * 50, name="a")], [lock(PW)], 1, 0, 16)
    r = js({"do": "fuzz", "path": put("fz", out.getvalue()), "password": PW, "all": True})[0]
    ok(f"cambiar cualquier bit de un fichero ({len(out.getvalue()) * 8} pruebas) impide abrirlo", r.get("wrong") == 0 and "ABIERTO" not in r["codes"] and not any(k.startswith("EXC") for k in r["codes"]), str(r))
    b = out.getvalue()
    opened = 0
    master = {}
    C.Container(io.BytesIO(b), PW, masters=master)
    for i in range(len(b) * 8):
        x = bytearray(b)
        x[i >> 3] ^= 1 << (i & 7)
        try:
            C.Container(io.BytesIO(bytes(x)), PW if bytes(x[29:56]) != b[29:56] else "", masters=master if bytes(x[29:56]) == b[29:56] else {}).verify()
            opened += 1
        except C.CipherError:
            pass
    ok("   y lo mismo con cipher.py", opened == 0, str(opened))
    for i, blob in enumerate([open(T("j2False"), "rb").read(), open(T("old2"), "rb").read(), open(T("old0"), "rb").read()]):
        o = {"do": "fuzz", "path": put("fz2", blob), "times": 1500, **[{"password": code}, {"password": "ñ v2"}, {"password": "ñ v1"}][i]}
        r = js(o)[0]
        ok(f"1500 recortes, añadidos y cambios al azar, formato v{3 - i}: nunca sale un contenido falso", r.get("wrong") == 0 and not any(k.startswith("EXC") for k in r["codes"]), str(r))
    # bloques cambiados de sitio, cortados en su frontera o traídos de otro fichero
    two = []
    for _ in range(2):
        out = io.BytesIO()
        C.create(out, [C.Item.of(bytes(4 * chunk), name="ceros")], [lock(PW, salt=bytes(16))], 1, 0, 16)
        two.append(out.getvalue())
    h = C.parse_header(two[0]).length
    st = chunk + 16
    cut = lambda b, i: b[h + i * st:h + (i + 1) * st]
    for text, b in [("intercambiar dos bloques", two[0][:h] + cut(two[0], 1) + cut(two[0], 0) + two[0][h + 2 * st:]),
                    ("cortar justo entre bloques", two[0][:h + 2 * st]),
                    ("meter un bloque de otro fichero con la misma clave", two[0][:h + st] + cut(two[1], 1) + two[0][h + 2 * st:]),
                    ("poner la cabecera de otro fichero", two[1][:h] + two[0][h:])]:
        r = js({"do": "open", "path": put("sw", b), "password": PW})[0]
        ok(text + " se detecta", r.get("error") in ("DAMAGED", "TRUNCATED") and error(lambda: C.Container(io.BytesIO(b), PW).verify()) in ("DAMAGED", "TRUNCATED"), str(r))
    # ---------------------------------------------------------------- escritos por quien sabe la clave, pero no por Cipher
    k = C.Kdf(*FAST, bytes(16))
    key, pre = os.urandom(32), C.MAGIC + bytes([3, 1, 16, 0]) + os.urandom(16)
    plain = C.Suite(1, C.hkdf(key, pre[8:], C.label("payload", 1), 32))

    def crafted(index: bytes, head: bytes = b"") -> bytes:
        body = C.struct.pack("<I", len(index)) + index
        body += bytes(C.padded_size(len(body)) - len(body))
        cut = [body[i:i + chunk] for i in range(0, len(body), chunk)]
        return (head or C.build_header(pre, key, [C.Lock(k.stretch(PW), k)])) + b"".join(plain.seal(C.nonce(i, i == len(cut) - 1), pre, x) for i, x in enumerate(cut))

    def both(b: bytes) -> tuple:
        """Qué dicen la aplicación y cipher.py del mismo fichero."""
        r = js({"do": "open", "path": put("raro", b), "password": PW})[0]
        try:
            c = C.Container(io.BytesIO(b), PW)
            c.verify()
            mine = [c.created, [[e.kind, e.name, e.size, e.type, e.mtime] for e in c.entries]]
        except C.CipherError as e:
            mine = e.code
        return r.get("error") or [r["created"], [[f["kind"], f["name"], f["size"], f["type"], f["mtime"]] for f in r["files"]]], mine

    fine = [0, [["", "a", 0, "", 0]]]
    odd = {
        '{"e":[{"n":"a","s":0}]}': fine, '{"e":[{"n":"a","s":0.0}]}': fine, '{"e":[{"k":null,"n":"a","s":0}]}': fine, '{"e":[{"k":"","n":"a","s":0}]}': fine,
        '{"e":[{"n":"a","s":0,"t":5,"m":"5"}]}': fine, '{"e":[{"n":"a","s":0,"t":[1],"m":[1]}]}': fine, '{"e":[{"n":"a","s":0,"m":1e400}]}': fine, '{"e":[{"n":"a","s":0,"m":9e15}]}': fine,
        '{"c":"x","e":[{"n":"a","s":0}]}': fine, '{"c":1e400,"e":[{"n":"a","s":0}]}': fine, '{"c":' + "9" * 5000 + ',"e":[{"n":"a","s":0}]}': fine, '{"c":true,"e":[{"n":"a","s":0}]}': fine,
        '{"c":7.9,"e":[{"n":"a","s":0,"m":-1.5}]}': [7, [["", "a", 0, "", -1]]], '{"e":[{"n":"\\ud800","s":0}]}': [0, [["", "\ufffd", 0, "", 0]]], '{"e":[{"n":"\\ud83d\\ude00","s":0}]}': [0, [["", "😀", 0, "", 0]]],
        '{"e":[{"k":"futuro","s":0}]}': [0, [["futuro", "", 0, "", 0]]], '{"e":[]}': [0, []],
        **{x: "DAMAGED" for x in (
            "", "null", "5", "[]", "{}", '{"e":null}', '{"e":{}}', '{"e":"ab"}', '{"e":[null]}', '{"e":[3]}', '{"e":[[]]}', '{"e":[]}x', '{"e":[],}', '\ufeff{"e":[]}', '{"c":NaN,"e":[]}',
            '{"e":[{"n":"a"}]}', '{"e":[{"n":"a","s":-1}]}', '{"e":[{"n":"a","s":0.5}]}', '{"e":[{"n":"a","s":false}]}', '{"e":[{"n":"a","s":"0"}]}', '{"e":[{"n":"a","s":99999999}]}', '{"e":[{"n":"a","s":9007199254740992}]}',
            '{"e":[{"s":0}]}', '{"e":[{"n":5,"s":0}]}', '{"e":[{"n":null,"s":0}]}', '{"e":[{"k":5,"n":"a","s":0}]}', '{"e":[{"k":false,"n":"a","s":0}]}', '{"e":[{"k":"note","n":5,"s":0}]}')},
    }
    bad = {x[:60]: r for x, want in odd.items() if (r := both(crafted(x.encode()))) != (want, want)}
    ok(f"{len(odd)} índices raros: las dos hacen lo mismo con cada uno", not bad, str(bad))
    deep = crafted(b'{"e":[],"z":' + b"[" * 100000 + b"]" * 100000 + b"}")
    ok("uno anidado sin fin no rompe cipher.py", error(lambda: C.Container(io.BytesIO(deep), PW)) == "DAMAGED")

    with open(T("bueno"), "wb") as f:
        C.create(f, [C.Item.of(b"hola", name="a")], [C.Lock(k.stretch(PW), k)], 1, 0, 16)
    p = subprocess.run([sys.executable, os.path.join(os.path.dirname(AQUI), "cipher.py"), "verify", T("bueno"), put("hondo", deep), T("bueno")], capture_output=True, text=True, encoding="utf-8", env={**os.environ, "CIPHER_PASSWORD": PW, "PYTHONIOENCODING": "utf-8"})
    ok("   y los demás de la lista se miran igual", p.returncode == 1 and p.stdout.count("entero y sin cambios") == 2 and "1 de 3" in p.stderr, p.stdout + p.stderr)

    def signed(slots: list) -> bytes:
        raw = pre + C.struct.pack("<H", sum(map(len, slots))) + bytes([len(slots)]) + b"".join(slots)
        return raw + C.hmac256(C.hkdf(key, pre[8:], C.label("header")), raw)
    slot = lambda p, n=0: C.build_header(pre, key, [C.Lock(bytes(32), C.Kdf(*p, bytes([n] * 16)))])[27:-32]
    mine = C.build_header(pre, key, [C.Lock(k.stretch(PW), k)])[27:-32]
    index = b'{"e":[{"n":"a","s":0}]}'
    ok("muchas cerraduras con la misma derivación valen", both(crafted(index, signed([mine] * 255))) == (fine, fine))
    top, slow = (C.KDF_ARGON2ID, 2097152, 8, 1), (C.KDF_PBKDF2, 10_000_000, 0, 0)
    heavy = {"una al máximo": ([slot(top)], ""), "dos": ([slot(top), slot(top, 1)], "HEADER"), "255": ([slot(top, n) for n in range(255)], "HEADER"), "PBKDF2 y Argon2id al máximo": ([slot(top), slot(slow)], ""),
             "dos PBKDF2": ([slot(slow), slot(slow, 1)], "HEADER"), "justo por encima": ([slot(top), mine], "HEADER")}
    got = {n: (js({"do": "inspect", "path": put("pesado", signed(x))})[0].get("error", ""), error(lambda: C.parse_header(signed(x)))) for n, (x, _) in heavy.items()}
    ok("no se acepta una cabecera que pida más cálculo del debido entre todas sus cerraduras", got == {n: (w, w) for n, (_, w) in heavy.items()}, str(got))

    # dos claves internas en un fichero: cada clave abriría una, pero la firma solo puede ser de la primera
    k2 = C.Kdf(*FAST, bytes([1] * 16))
    twin = crafted(index, signed([mine, C.build_header(pre, os.urandom(32), [C.Lock(k2.stretch("la otra"), k2)])[27:-32]]))
    r = js({"do": "open", "path": put("twin", twin), "password": PW}, {"do": "open", "path": T("twin"), "password": "la otra"})
    ok("un fichero no puede enseñar cosas distintas con dos claves", "files" in r[0] and r[1].get("error") == "DAMAGED" == error(lambda: C.Container(io.BytesIO(twin), "la otra")), str(r))

    # fichero llave: los límites son para cifrar, y lo que ya se cifró sin ellos se sigue abriendo
    empty, top = put("sin nada", b""), C.MAX_KEYFILE
    C.MAX_KEYFILE = 2999
    ok("un fichero llave vacío o demasiado grande no sirve para cifrar, pero sí para abrir", error(lambda: C.keyfile_digest(empty, new=True)) == "KEYFILE" == error(lambda: C.keyfile_digest(kf, new=True))
       and C.keyfile_digest(empty) == hashlib.sha256().digest() and C.keyfile_digest(kf) == kd)
    C.MAX_KEYFILE = top
    some = [put(f"llave{n}", os.urandom(n)) for n in (1, 1 << 24, (1 << 24) + 1, 5 * (1 << 22), 23_456_789)]
    r = js(*({"do": "digest", "path": p} for p in some))
    ok("la huella de un fichero llave es la misma, entera o por partes", r == [C.keyfile_digest(p).hex() for p in some], str(r))

    # buzones: claves y encapsulados imposibles, y nombres que no caben
    m = js({"do": "mailbox", "name": "ñ" * 150})[0]
    public, name = C.read_mailbox_card(m["card"])
    ok("el nombre de un buzón que no cabe se corta sin partir una letra, y el enlace sirve", name == "ñ" * 100)
    ok("cipher.py no lo acepta", error(lambda: C.mailbox_card(public, "ñ" * 101)) == "NAME" and C.mailbox_card(public, "ñ" * 100))
    out = io.BytesIO()
    C.create(out, [C.Item.of(b"x", name="x")], [C.Lock(mailbox=public)], 1, 0, 16)
    b = bytearray(out.getvalue())
    b[27 + 3 + 1 + 1088:27 + 3 + 1 + 1120] = bytes(32)
    r = js({"do": "open", "path": put("nulo", bytes(b)), "seed": m["seed"]})[0]
    ok("un encapsulado imposible es como el de otro buzón", r.get("error") == "BAD_MAILBOX" == error(lambda: C.Container(io.BytesIO(bytes(b)), mailbox=bytes.fromhex(m["seed"]))), str(r))
    wrong = [bytes([1, 1]) + x + b"yo" for x in (public[:1184] + bytes(32), b"\xff" * 1152 + public[1152:])]
    cards = [base64.urlsafe_b64encode(x).decode() for x in wrong]
    r = js({"do": "card", "list": cards + [m["card"]]})[0]
    ok("un enlace de buzón con una clave que no vale se rechaza al leerlo", r == [False, False, True] and all(error(lambda: C.read_mailbox_card(c)) == "CARD" for c in cards), str(r))

    ok("lo que no es de Cipher se reconoce", js({"do": "open", "path": put("no", b"%PDF-1.7 hola"), "password": "x"})[0].get("error") == "NOT_CIPHER")
    v9 = bytearray(two[0])
    v9[4] = 9
    ok("una versión futura se explica", js({"do": "open", "path": put("v9", bytes(v9)), "password": "x"})[0].get("error") == "VERSION" == error(lambda: C.Container(io.BytesIO(bytes(v9)), "x")))

    # ---------------------------------------------------------------- piezas sueltas
    sizes = [0, 1, 127, 128, 129, 255, 256, 257, 1023, 4095, 65535, 65536, 65537, 10**6, 2**31 - 1, 2**31, 2**32, 2**32 + 1, 2**40 + 12345, 2**52 - 1] + [int.from_bytes(os.urandom(5), "big") for _ in range(400)]
    r = js({"do": "sizes", "list": sizes})[0]
    ok("relleno: mismas cuentas, nunca menos y como mucho un 12 % más", r == [C.padded_size(n) for n in sizes] and all(n <= p <= max(128, n * 1.12 + 1) for n, p in zip(sizes, r)))
    codes = [C.new_recovery_code() for _ in range(200)]
    bad = [c[:3] + ("7" if c[3] != "7" else "8") + c[4:] for c in codes]
    r = js({"do": "codes", "list": codes + [c.lower().replace("-", "") for c in codes] + bad + ["", "hola", "0" * 24]})[0]
    ok("códigos de recuperación: se leen igual y se detecta una letra mal", r["read"][:400] == codes * 2 and r["read"][400:] == [None] * 203 and all(C.read_recovery_code(c) == c for c in r["made"]) and len(set(r["made"])) == 200)
    r = js({"do": "text", "path": T("fz")})[0]
    ok("mensajes: se encuentran dentro de un correo, citados, en un enlace o en Base64", all(r["ok"]) and all(r["no"]), str(r))
    ok("mensajes: cipher.py lee los mismos", all(C.find_message(t) == open(T("fz"), "rb").read() for t in (r["armor"], "Hola\n" + r["armor"] + "\nadiós", "\r\n".join("> " + x for x in r["armor"].split("\n")))) and C.armor(open(T("fz"), "rb").read()) == r["armor"])
    r = js({"do": "nonces", "times": 400})[0]
    ok(f"ninguna pareja de clave y nonce se repite ({r.get('n')} cifrados con AES)", r.get("n", 0) > 5000 and r["n"] == r["distinct"], str(r))
    names = {"../../etc/passwd": "etc/passwd", "a\u202egpj.exe": "agpj.exe", "C:\\Windows\\x.txt": "C_/Windows/x.txt", "con.txt": "_con.txt", "...": "sin nombre", "": "sin nombre", "a/./b//c.": "a/b/c", "x\u200b.pdf": "x.pdf",
             ".git/.env": ".git/.env", " a. ": "a", "y" * 300 + ".jpeg": "y" * 235 + ".jpeg", "👨\u200d👩\u200d👧.jpg": "👨\u200d👩\u200d👧.jpg"}
    ok("los nombres recibidos no pueden salirse de la carpeta ni disfrazarse", all(C.safe_path(k).replace(os.sep, "/") == v for k, v in names.items()), str({k: C.safe_path(k) for k in names}))
    for native in (False, True):
        r = js({"do": "selftest"}, sin_nativo=native)[0]
        ok(f"autocomprobación ({len(r) if isinstance(r, list) else 0} pruebas){' sin criptografía nativa' if native else ''}", isinstance(r, list) and all(x["ok"] for x in r), str(r))

    print(f"\n{'FALLOS: ' + str(len(fallos)) if fallos else 'Todo correcto'} ({time.time() - t0:.0f} s)")
    return 1 if fallos else 0


if __name__ == "__main__":
    raise SystemExit(main())
