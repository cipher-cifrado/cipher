/* CIPHER engine v2 — se ejecuta tanto en el Web Worker como en el hilo principal.
 * Requiere: crypto.subtle y (para Argon2id) el global `hashwasm`. */
(function (root) {
  'use strict';

  const MAGIC = [0x42, 0x43, 0x50, 0x48]; // "BCPH"
  const V2_HEADER_LEN = 72;
  const V2_PRE_COMMIT = 40;
  const V1_HEADER_LEN = 37;
  const KDF_PBKDF2 = 1, KDF_ARGON2ID = 2;
  const FLAG_KEYFILE = 0x01, KNOWN_FLAGS = 0x01;
  const NONCE_META = 0x02, NONCE_LAST = 0x01;
  const TAG = 16;
  const MAX_META = 65536;
  const te = new TextEncoder();
  const INFO_ENC = te.encode('CIPHER-v2/enc');
  const INFO_COMMIT = te.encode('CIPHER-v2/commit');

  const PROFILES = {
    standard: { kdf: KDF_ARGON2ID, p1: 65536, p2: 3, p3: 4, label: 'Argon2id · 64 MiB · t=3 · p=4' },
    max:      { kdf: KDF_ARGON2ID, p1: 262144, p2: 4, p3: 4, label: 'Argon2id · 256 MiB · t=4 · p=4' },
    compat:   { kdf: KDF_PBKDF2,   p1: 600000, p2: 0, p3: 0, label: 'PBKDF2-SHA256 · 600 000 iter.' },
  };

  class CipherError extends Error {
    constructor(code, message) { super(message); this.code = code; this.name = 'CipherError'; }
  }

  const subtle = (root.crypto && root.crypto.subtle) || null;

  // ---------- utilidades ----------
  function rand(n) { return root.crypto.getRandomValues(new Uint8Array(n)); }
  function u8(buf) { return buf instanceof Uint8Array ? buf : new Uint8Array(buf); }
  function concat(parts) {
    let n = 0; for (const p of parts) n += p.length;
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function hex(b) { return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); }
  function unhex(s) { const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16); return o; }
  function b64dec(s) { const bin = atob(s); const o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; }
  function eq(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
  function wipe(b) { if (b && b.fill) b.fill(0); }

  function nonce(prefix, counter, flag) {
    const n = new Uint8Array(12);
    n.set(prefix, 0);
    new DataView(n.buffer).setUint32(7, counter >>> 0, false);
    n[11] = flag;
    return n;
  }

  // Fuente de bytes uniforme: Blob/File (lectura por rangos) o Uint8Array.
  function makeSource(src) {
    if (src instanceof Uint8Array) {
      return { size: src.length, read: async (o, n) => src.subarray(o, o + n) };
    }
    return { size: src.size, read: async (o, n) => new Uint8Array(await src.slice(o, o + n).arrayBuffer()) };
  }

  // ---------- cabecera ----------
  function buildHeader(prof, flags, chunkLog2, salt, prefix) {
    const h = new Uint8Array(V2_HEADER_LEN);
    const dv = new DataView(h.buffer);
    h.set(MAGIC, 0); h[4] = 2; h[5] = flags; h[6] = prof.kdf;
    dv.setUint32(7, prof.p1, true); dv.setUint32(11, prof.p2, true);
    h[15] = prof.p3; h[16] = chunkLog2;
    h.set(salt, 17); h.set(prefix, 33);
    return h;
  }

  function parseHeader(b) {
    if (b.length < 5 || MAGIC.some((m, i) => b[i] !== m)) throw new CipherError('NOT_CIPHER', 'No es un blob CIPHER (cabecera ausente).');
    const ver = b[4];
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (ver === 1) {
      if (b.length < 9) throw new CipherError('CORRUPT', 'Blob v1 demasiado corto.');
      const it = dv.getUint32(5, true);
      if (it < 1000 || it > 10000000) throw new CipherError('BAD_PARAMS', 'Parámetros KDF inválidos.');
      return { version: 1, kdf: KDF_PBKDF2, p1: it, flags: 0 };
    }
    if (ver !== 2) throw new CipherError('VERSION', 'Versión de formato no soportada: v' + ver + '.');
    if (b.length < V2_HEADER_LEN) throw new CipherError('CORRUPT', 'Cabecera v2 truncada.');
    const h = {
      version: 2, flags: b[5], kdf: b[6], p1: dv.getUint32(7, true), p2: dv.getUint32(11, true), p3: b[15],
      chunkLog2: b[16], salt: b.slice(17, 33), prefix: b.slice(33, 40), commit: b.slice(40, 72), raw: b.slice(0, 72),
    };
    if (h.flags & ~KNOWN_FLAGS) throw new CipherError('BAD_PARAMS', 'Flags desconocidos en la cabecera.');
    if (h.kdf === KDF_ARGON2ID) {
      if (!(h.p1 >= 8192 && h.p1 <= 1048576 && h.p2 >= 1 && h.p2 <= 20 && h.p3 >= 1 && h.p3 <= 16))
        throw new CipherError('BAD_PARAMS', 'Parámetros Argon2id fuera de rango.');
    } else if (h.kdf === KDF_PBKDF2) {
      if (!(h.p1 >= 100000 && h.p1 <= 10000000 && h.p2 === 0 && h.p3 === 0))
        throw new CipherError('BAD_PARAMS', 'Parámetros PBKDF2 fuera de rango.');
    } else throw new CipherError('BAD_PARAMS', 'KDF desconocido (' + h.kdf + ').');
    if (h.chunkLog2 < 12 || h.chunkLog2 > 24) throw new CipherError('BAD_PARAMS', 'Tamaño de bloque fuera de rango.');
    return h;
  }

  function describeHeader(h) {
    if (h.version === 1) return { version: 1, kdf: 'PBKDF2-SHA256 · ' + h.p1.toLocaleString('es-ES') + ' iter.', keyfile: false, chunk: null };
    const kdf = h.kdf === KDF_ARGON2ID
      ? 'Argon2id · ' + (h.p1 / 1024) + ' MiB · t=' + h.p2 + ' · p=' + h.p3
      : 'PBKDF2-SHA256 · ' + h.p1.toLocaleString('es-ES') + ' iter.';
    return { version: 2, kdf, keyfile: !!(h.flags & FLAG_KEYFILE), chunk: 1 << h.chunkLog2 };
  }

  // ---------- derivación ----------
  function normPassword(pw) { return te.encode(String(pw).normalize('NFC')); }

  async function runKdf(kdf, p1, p2, p3, pw, salt) {
    if (kdf === KDF_ARGON2ID) {
      if (!root.hashwasm || !root.hashwasm.argon2id) throw new CipherError('NO_ARGON', 'Argon2id no disponible en este navegador (WebAssembly bloqueado).');
      return u8(await root.hashwasm.argon2id({
        password: pw, salt, parallelism: p3, iterations: p2, memorySize: p1, hashLength: 32, outputType: 'binary',
      }));
    }
    const km = await subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits']);
    return u8(await subtle.deriveBits({ name: 'PBKDF2', salt, iterations: p1, hash: 'SHA-256' }, km, 256));
  }

  async function subkeys(ikm, salt, kfDigest) {
    const hk = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
    const hsalt = kfDigest || salt;
    const encKey = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: hsalt, info: INFO_ENC }, hk,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const commitKey = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: hsalt, info: INFO_COMMIT }, hk,
      { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']);
    return { encKey, commitKey };
  }

  async function sha256(bytes) { return u8(await subtle.digest('SHA-256', bytes)); }

  // ---------- cifrado ----------
  /* opts: { kind:'text'|'file', data?:Uint8Array, file?:Blob, name?, mime?, mtime?, password, keyfileDigest?:Uint8Array,
   *         profile:'standard'|'max'|'compat', chunkLog2?:number, onStage?, onProgress?, onChunk:async(Uint8Array), isAborted? } */
  async function encrypt(opts) {
    const prof = PROFILES[opts.profile || 'standard'];
    if (!prof) throw new CipherError('BAD_PARAMS', 'Perfil desconocido.');
    const chunkLog2 = opts.chunkLog2 || 20;
    const src = makeSource(opts.kind === 'text' ? opts.data : opts.file);
    const kf = opts.keyfileDigest || null;
    const salt = opts._salt || rand(16);
    const prefix = opts._prefix || rand(7);
    const header = buildHeader(prof, kf ? FLAG_KEYFILE : 0, chunkLog2, salt, prefix);
    const stage = opts.onStage || (() => {}), progress = opts.onProgress || (() => {});
    const aborted = opts.isAborted || (() => false);

    stage('kdf');
    const pw = normPassword(opts.password);
    const ikm = await runKdf(prof.kdf, prof.p1, prof.p2, prof.p3, pw, salt);
    wipe(pw);
    const { encKey, commitKey } = await subkeys(ikm, salt, kf);
    wipe(ikm);
    header.set(u8(await subtle.sign('HMAC', commitKey, header.subarray(0, V2_PRE_COMMIT))), V2_PRE_COMMIT);
    const aad = header;

    const meta = opts.kind === 'text'
      ? { t: 'text', s: src.size }
      : { t: 'file', n: opts.name || 'fichero', m: opts.mime || '', d: opts.mtime || 0, s: src.size };
    const mct = u8(await subtle.encrypt({ name: 'AES-GCM', iv: nonce(prefix, 0, NONCE_META), additionalData: aad }, encKey, te.encode(JSON.stringify(meta))));
    const lenBuf = new Uint8Array(4); new DataView(lenBuf.buffer).setUint32(0, mct.length, true);

    const cs = 1 << chunkLog2;
    const n = Math.max(1, Math.ceil(src.size / cs));
    const outSize = V2_HEADER_LEN + 4 + mct.length + src.size + n * TAG;
    await opts.onChunk(header.slice(), { outSize });
    await opts.onChunk(concat([lenBuf, mct]));

    stage('data');
    let done = 0;
    for (let i = 0; i < n; i++) {
      if (aborted()) throw new CipherError('ABORTED', 'Operación cancelada.');
      const want = Math.min(cs, src.size - done);
      const pt = await src.read(done, want);
      const ct = u8(await subtle.encrypt({ name: 'AES-GCM', iv: nonce(prefix, i + 1, i === n - 1 ? NONCE_LAST : 0), additionalData: aad }, encKey, pt));
      done += pt.length;
      await opts.onChunk(ct);
      progress(done, src.size);
    }
    return { meta, outSize };
  }

  // ---------- descifrado ----------
  /* opts: { source: Blob|Uint8Array, password, keyfileDigest?, onStage?, onProgress?, onMeta?, onChunk:async(Uint8Array), isAborted? } */
  async function decrypt(opts) {
    const src = makeSource(opts.source);
    const stage = opts.onStage || (() => {}), progress = opts.onProgress || (() => {});
    const aborted = opts.isAborted || (() => false);
    const head = await src.read(0, Math.min(src.size, V2_HEADER_LEN));
    const h = parseHeader(head);
    if (h.version === 1) return decryptV1(src, opts);

    if ((h.flags & FLAG_KEYFILE) && !opts.keyfileDigest)
      throw new CipherError('KEYFILE_REQUIRED', 'Este blob se cifró con fichero llave. Añádelo para descifrar.');
    stage('kdf');
    const pw = normPassword(opts.password);
    const ikm = await runKdf(h.kdf, h.p1, h.p2, h.p3, pw, h.salt);
    wipe(pw);
    const { encKey, commitKey } = await subkeys(ikm, h.salt, (h.flags & FLAG_KEYFILE) ? opts.keyfileDigest : null);
    wipe(ikm);
    const ok = await subtle.verify('HMAC', commitKey, h.commit, h.raw.subarray(0, V2_PRE_COMMIT));
    if (!ok) throw new CipherError('BAD_KEY', (h.flags & FLAG_KEYFILE)
      ? 'Clave o fichero llave incorrectos (o cabecera manipulada).'
      : 'Clave incorrecta (o cabecera manipulada).');
    const aad = h.raw;

    if (src.size < V2_HEADER_LEN + 4) throw new CipherError('CORRUPT', 'Blob truncado.');
    const mlen = new DataView((await src.read(V2_HEADER_LEN, 4)).slice().buffer).getUint32(0, true);
    if (!(mlen > TAG && mlen <= MAX_META + TAG) || V2_HEADER_LEN + 4 + mlen > src.size)
      throw new CipherError('CORRUPT', 'Bloque de metadatos inválido.');
    let meta;
    try {
      const mpt = u8(await subtle.decrypt({ name: 'AES-GCM', iv: nonce(h.prefix, 0, NONCE_META), additionalData: aad }, encKey, await src.read(V2_HEADER_LEN + 4, mlen)));
      meta = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(mpt));
    } catch (e) { throw new CipherError('CORRUPT', 'Metadatos alterados o corruptos.'); }
    meta.version = 2;
    meta.info = describeHeader(h);
    if (opts.onMeta) await opts.onMeta(meta);

    stage('data');
    const bodyStart = V2_HEADER_LEN + 4 + mlen;
    const body = src.size - bodyStart;
    const cs = (1 << h.chunkLog2) + TAG;
    if (body < TAG) throw new CipherError('CORRUPT', 'Blob truncado (falta el bloque final).');
    const n = Math.ceil(body / cs);
    let doneCt = 0, donePt = 0;
    for (let i = 0; i < n; i++) {
      if (aborted()) throw new CipherError('ABORTED', 'Operación cancelada.');
      const ln = Math.min(cs, body - doneCt);
      if (ln < TAG) throw new CipherError('CORRUPT', 'Bloque final truncado.');
      let pt;
      try {
        pt = u8(await subtle.decrypt({ name: 'AES-GCM', iv: nonce(h.prefix, i + 1, i === n - 1 ? NONCE_LAST : 0), additionalData: aad }, encKey, await src.read(bodyStart + doneCt, ln)));
      } catch (e) { throw new CipherError('CORRUPT', 'Bloque ' + (i + 1) + '/' + n + ' alterado, reordenado o truncado.'); }
      doneCt += ln; donePt += pt.length;
      await opts.onChunk(pt);
      progress(doneCt, body);
    }
    if (typeof meta.s === 'number' && meta.s !== donePt) throw new CipherError('CORRUPT', 'El tamaño descifrado no coincide con los metadatos.');
    return { meta };
  }

  // Formato v1 (monobloque, PBKDF2 sin normalizar, nombre empaquetado en ficheros)
  async function decryptV1(src, opts) {
    if (src.size > 2 * 1024 * 1024 * 1024) throw new CipherError('TOO_BIG', 'Blob v1 demasiado grande.');
    const blob = await src.read(0, src.size);
    if (blob.length < V1_HEADER_LEN + TAG) throw new CipherError('CORRUPT', 'Blob v1 demasiado corto.');
    const it = new DataView(blob.buffer, blob.byteOffset, blob.byteLength).getUint32(5, true);
    (opts.onStage || (() => {}))('kdf');
    const km = await subtle.importKey('raw', te.encode(opts.password), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle.deriveKey({ name: 'PBKDF2', salt: blob.slice(9, 25), iterations: it, hash: 'SHA-256' }, km,
      { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    let pt;
    try { pt = u8(await subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(25, 37) }, key, blob.slice(37))); }
    catch (e) { throw new CipherError('BAD_KEY', 'Descifrado v1 fallido: clave incorrecta o datos alterados.'); }
    const meta = { version: 1, info: describeHeader({ version: 1, p1: it }), legacy: true };
    if (opts.legacyKind === 'file' && pt.length >= 2) {
      const nl = new DataView(pt.buffer, pt.byteOffset, pt.byteLength).getUint16(0, true);
      if (pt.length >= 2 + nl) {
        meta.t = 'file'; meta.n = new TextDecoder().decode(pt.subarray(2, 2 + nl));
        pt = pt.slice(2 + nl);
      }
    }
    if (!meta.t) meta.t = 'text';
    meta.s = pt.length;
    if (opts.onMeta) await opts.onMeta(meta);
    await opts.onChunk(pt);
    (opts.onProgress || (() => {}))(1, 1);
    return { meta };
  }

  // ---------- autotest con vectores conocidos (generados con la implementación Python) ----------
  async function selfTest(kat) {
    const results = [];
    const check = async (name, fn) => {
      const t0 = Date.now();
      try { const ok = await fn(); results.push({ name, ok: !!ok, ms: Date.now() - t0 }); }
      catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, error: String(e && e.message || e) }); }
    };
    await check('AES-256-GCM', async () => {
      const k = kat.aesgcm;
      const key = await subtle.importKey('raw', unhex(k.key), 'AES-GCM', false, ['encrypt']);
      return hex(u8(await subtle.encrypt({ name: 'AES-GCM', iv: unhex(k.iv), additionalData: unhex(k.aad) }, key, unhex(k.pt)))) === k.ct;
    });
    await check('PBKDF2-SHA256', async () => {
      const k = kat.pbkdf2;
      return hex(await runKdf(KDF_PBKDF2, k.iter, 0, 0, unhex(k.pw), unhex(k.salt))) === k.out;
    });
    await check('HKDF-SHA256', async () => {
      const k = kat.hkdf;
      const hk = await subtle.importKey('raw', unhex(k.ikm), 'HKDF', false, ['deriveBits']);
      return hex(u8(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: unhex(k.salt), info: unhex(k.info) }, hk, 256))) === k.out;
    });
    await check('Argon2id', async () => {
      const k = kat.argon2id;
      return hex(await runKdf(KDF_ARGON2ID, k.m, k.t, k.p, unhex(k.pw), unhex(k.salt))) === k.out;
    });
    await check('Contenedor v2', async () => {
      const parts = [];
      await decrypt({ source: b64dec(kat.v2.blob), password: kat.v2.pw, onChunk: async (c) => parts.push(c.slice()) });
      return hex(concat(parts)) === kat.v2.pt;
    });
    await check('Contenedor v1', async () => {
      const parts = [];
      await decrypt({ source: b64dec(kat.v1.blob), password: kat.v1.pw, onChunk: async (c) => parts.push(c.slice()) });
      return hex(concat(parts)) === kat.v1.pt;
    });
    await check('Detección de manipulación', async () => {
      const b = b64dec(kat.v2.blob); b[b.length - 3] ^= 1;
      try { await decrypt({ source: b, password: kat.v2.pw, onChunk: async () => {} }); return false; }
      catch (e) { return e.code === 'CORRUPT'; }
    });
    await check('Clave incorrecta', async () => {
      try { await decrypt({ source: b64dec(kat.v2.blob), password: kat.v2.pw + 'x', onChunk: async () => {} }); return false; }
      catch (e) { return e.code === 'BAD_KEY'; }
    });
    return results;
  }

  root.CipherEngine = {
    PROFILES, CipherError, V2_HEADER_LEN, encrypt, decrypt, parseHeader, describeHeader, selfTest, sha256, hex,
  };
})(typeof self !== 'undefined' ? self : globalThis);
