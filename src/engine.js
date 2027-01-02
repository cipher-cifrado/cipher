/* Cipher: motor de cifrado.
 *
 * Escribe el formato v3 y abre v1, v2 y v3. La especificación está en docs/FORMATO.md y hay una
 * segunda implementación independiente en cipher.py. No toca la página: el mismo código se ejecuta
 * en un Web Worker, en la propia página (si no hay Workers) y dentro de los sobres.
 *
 * Usa la criptografía nativa del navegador (Web Crypto) y, donde falta, las bibliotecas de vendor/. */
(function (root) {
  'use strict';

  const V = root.CipherVendor || {};
  const webcrypto = root.crypto;
  // CIPHER_FORCE_JS solo lo definen las pruebas, para ejercitar el camino sin criptografía nativa.
  const subtle = root.CIPHER_FORCE_JS ? null : (webcrypto && webcrypto.subtle) || null;

  // ------------------------------------------------------------------ constantes
  const MAGIC = [0x42, 0x43, 0x50, 0x48]; // "BCPH"
  const PREAMBLE = 24; // parte inmutable de la cabecera v3, autenticada en cada bloque
  const TAG = 16;
  const SUITE_AES = 1; // AES-256-GCM
  const SUITE_DOUBLE = 2; // AES-256-GCM y, encima, ChaCha20-Poly1305 con otra clave
  const KDF_PBKDF2 = 1;
  const KDF_ARGON2ID = 2;
  const SLOT_PASSWORD = 1;
  const SLOT_MAILBOX = 2;
  const NEEDS_KEYFILE = 0x01;
  const IS_RECOVERY = 0x02;
  const KEM_XWING = 1;
  const KEM_CT = 1120;
  const CHUNK_LOG2 = 20;
  const MAX_MANIFEST = 32 * 1024 * 1024;
  const MIN_CONTENT = 128;
  const MAX_ARGON2 = 16777216; // memoria en KiB por pasadas: lo que puede pedir una cerradura, y también todas las de un fichero
  const MAX_PBKDF2 = 10000000;
  const MAX_TIME = 8.64e15; // la fecha más lejana que entiende JavaScript, en milisegundos
  const MAX_CARD_NAME = 200; // bytes
  const WIDTH = 4; // bloques en paralelo

  const te = new TextEncoder();
  const td = new TextDecoder('utf-8', { fatal: true });
  const tdIndex = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }); // el índice no lleva marca de orden: si la hay, no es JSON

  /* Niveles de protección al cifrar. p = 1 a propósito: un navegador calcula Argon2id en un solo hilo,
   * así que más "carriles" no aceleran nada aquí y sí se lo pondrían más fácil a quien ataque. */
  const LEVELS = {
    alto: { suite: SUITE_AES, kdf: { id: KDF_ARGON2ID, p1: 262144, p2: 3, p3: 1 } },
    maximo: { suite: SUITE_DOUBLE, kdf: { id: KDF_ARGON2ID, p1: 524288, p2: 4, p3: 1 } },
  };

  /* Los códigos de recuperación son 120 bits al azar: nadie puede probarlos todos, así que no necesitan el
   * paso caro. Con esta derivación mínima, crearlos y abrir con ellos es inmediato. */
  const RECOVERY_KDF = { id: KDF_ARGON2ID, p1: 8192, p2: 1, p3: 1 };

  // ------------------------------------------------------------------ errores
  const MESSAGES = {
    NOT_CIPHER: 'Esto no está cifrado con Cipher.',
    VERSION: 'Está cifrado con una versión de Cipher más nueva que esta. Actualiza Cipher para abrirlo.',
    HEADER: 'El principio del fichero está dañado y no se puede leer.',
    DAMAGED: 'Está dañado o alguien lo ha modificado.',
    TRUNCATED: 'Está incompleto o dañado. Vuelve a descargarlo o a copiarlo.',
    BAD_KEY: 'La clave no es correcta.',
    BAD_KEY_OR_KEYFILE: 'La clave o el fichero llave no son correctos.',
    KEYFILE_REQUIRED: 'Se cifró con un fichero llave. Añádelo para poder abrirlo.',
    MAILBOX_REQUIRED: 'Está cifrado para un buzón. Hace falta el fichero de ese buzón.',
    BAD_MAILBOX: 'Está cifrado para otro buzón, no para este.',
    MEMORY: 'Este dispositivo no tiene memoria libre suficiente para comprobar la clave.',
    READ: 'No se ha podido leer uno de los ficheros. Puede que se haya movido o cambiado.',
    TOO_BIG: 'Es demasiado grande para este dispositivo.',
    ABORTED: 'Cancelado.',
    NOT_COPY: 'En esa carpeta no hay ninguna copia de Cipher.',
    NO_INDEX: 'Ahí hay ficheros cifrados, pero no está «indice.enc», el que sabe cómo se llama cada uno.',
    NOT_THIS_COPY: 'Ese fichero no es de esta copia.',
    NOT_THERE: 'No está en la carpeta de la copia. Si es de la nube, puede que aún no haya terminado de subirse.',
    NO_REACH: 'No se ha podido leer. Si está en la nube, comprueba que tienes conexión.',
    HELD: 'Antes de cambiar nada en esta copia, mira el aviso que sale arriba.',
    BUSY: 'Esta copia ya se está usando en otra pestaña. Espera a que termine.',
    KEY_CHANGED: 'La clave de esta copia se ha cambiado desde otro sitio. Ciérrala y ábrela con la nueva.',
    PARAMS: 'Faltan datos para cifrar.',
    UNEXPECTED: 'Ha ocurrido un error que Cipher no esperaba.',
  };
  class CipherError extends Error {
    constructor(code, detail) {
      super(MESSAGES[code] || code);
      this.name = 'CipherError';
      this.code = code;
      this.detail = detail || '';
    }
  }
  const fail = (code, detail) => { throw new CipherError(code, detail); };

  // ------------------------------------------------------------------ utilidades
  const u8 = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
  const random = (n) => webcrypto.getRandomValues(new Uint8Array(n));
  const wipe = (...bufs) => { for (const b of bufs) if (b && b.fill) b.fill(0); };
  function concat(...parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (n) => { const b = new Uint8Array(4); view(b).setUint32(0, n, true); return b; };
  const u16 = (n) => { const b = new Uint8Array(2); view(b).setUint16(0, n, true); return b; };
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
  function equal(a, b) { // sin atajos: tarda lo mismo acierte o falle
    if (a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
  }

  // ------------------------------------------------------------------ primitivas
  async function sha256(data) {
    return subtle ? u8(await subtle.digest('SHA-256', data)) : V.sha256(data);
  }
  /* La huella de un fichero entero. Los grandes, por partes, para no tenerlos enteros en memoria: eso Web Crypto no sabe hacerlo. */
  async function digestOf(blob) {
    const r = reader(blob);
    const part = 4 * 1024 * 1024;
    if (r.size <= 4 * part) return sha256(await r.read(0, r.size));
    const h = V.sha256.create();
    for (let at = 0; at < r.size; at += part) {
      const b = await r.read(at, part);
      if (b.length !== Math.min(part, r.size - at)) fail('READ', blob.name);
      h.update(b);
    }
    return h.digest();
  }
  async function hmac(key, data) {
    if (!subtle) return V.hmac(key, data);
    const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return u8(await subtle.sign('HMAC', k, data));
  }
  async function hkdf(ikm, salt, info, length) {
    if (!subtle) return V.hkdf(ikm, salt, info, length);
    const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return u8(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, length * 8));
  }

  // Un cifrador autenticado: seal(nonce, aad, claro) y open(nonce, aad, cifrado). open lanza si no es auténtico.
  async function aes(raw) {
    if (!subtle) {
      const key = raw.slice();
      return {
        seal: async (n, a, p) => V.gcm(key, n, a).encrypt(p),
        open: async (n, a, c) => V.gcm(key, n, a).decrypt(c),
      };
    }
    const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return {
      seal: async (n, a, p) => u8(await subtle.encrypt({ name: 'AES-GCM', iv: n, additionalData: a }, key, p)),
      open: async (n, a, c) => u8(await subtle.decrypt({ name: 'AES-GCM', iv: n, additionalData: a }, key, c)),
    };
  }
  // ChaCha20-Poly1305: nativo donde ya existe (es cuatro veces más rápido) y si no, el de noble-ciphers.
  let nativeChacha = null;
  async function chacha(raw) {
    const importNative = () => subtle.importKey('raw-secret', raw, 'ChaCha20-Poly1305', false, ['encrypt', 'decrypt']);
    if (nativeChacha === null) {
      try {
        const probe = u8(await subtle.encrypt({ name: 'ChaCha20-Poly1305', iv: new Uint8Array(12) }, await importNative(), te.encode('cipher')));
        nativeChacha = equal(probe, V.chacha20poly1305(raw, new Uint8Array(12)).encrypt(te.encode('cipher')));
      } catch (e) { nativeChacha = false; }
    }
    if (nativeChacha) {
      const key = await importNative();
      return {
        seal: async (n, a, p) => u8(await subtle.encrypt({ name: 'ChaCha20-Poly1305', iv: n, additionalData: a }, key, p)),
        open: async (n, a, c) => u8(await subtle.decrypt({ name: 'ChaCha20-Poly1305', iv: n, additionalData: a }, key, c)),
      };
    }
    const key = raw.slice();
    return {
      seal: async (n, a, p) => V.chacha20poly1305(key, n, a).encrypt(p),
      open: async (n, a, c) => V.chacha20poly1305(key, n, a).decrypt(c),
    };
  }

  const keyBytes = (suite) => (suite === SUITE_DOUBLE ? 64 : 32);
  const overhead = (suite) => (suite === SUITE_DOUBLE ? 2 * TAG : TAG);
  async function cipherFor(suite, keys) {
    const inner = await aes(keys.subarray(0, 32));
    if (suite === SUITE_AES) return inner;
    const outer = await chacha(keys.subarray(32, 64));
    return {
      seal: async (n, a, p) => outer.seal(n, a, await inner.seal(n, a, p)),
      open: async (n, a, c) => inner.open(n, a, await outer.open(n, a, c)),
    };
  }

  /* De la clave escrita a 32 bytes. Es el paso caro a propósito. `version` es la del formato que se abre o se
   * escribe: cada uno convertía el texto en bytes a su manera. */
  async function stretch(kdf, password, version) {
    const bytes = passwordBytes(password, version);
    try {
      if (kdf.id === KDF_PBKDF2) {
        if (!subtle) return V.pbkdf2(bytes, kdf.salt, kdf.p1, 32);
        const k = await subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
        return u8(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: kdf.salt, iterations: kdf.p1 }, k, 256));
      }
      const args = [bytes, kdf.salt, kdf.p1, kdf.p2, kdf.p3, 32];
      let wasm = typeof root.WebAssembly === 'object' && !root.CIPHER_FORCE_JS;
      if (wasm) {
        try { return u8(await V.argon2idWasm(...args)); } catch (e) {
          if (e instanceof RangeError || /memory/i.test(String(e && e.message))) fail('MEMORY');
          wasm = false; // WebAssembly bloqueado (modo aislamiento de iOS, políticas de empresa…): sigue en JavaScript
        }
      }
      try { return V.argon2idJs(...args); } catch (e) {
        if (e instanceof RangeError) fail('MEMORY');
        throw e;
      }
    } finally { wipe(bytes); }
  }

  // ------------------------------------------------------------------ claves y códigos de recuperación
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // sin I, L, O ni U: no se confunden al copiarlos a mano
  function luhn32(digits) { // dígito de control: detecta una letra cambiada o dos intercambiadas
    let sum = 0;
    for (let i = digits.length - 1, dbl = true; i >= 0; i--, dbl = !dbl) {
      const x = digits[i] * (dbl ? 2 : 1);
      sum += Math.floor(x / 32) + (x % 32);
    }
    return (32 - (sum % 32)) % 32;
  }
  const grouped = (s) => s.match(/.{5}/g).join('-');
  function newRecoveryCode() { // 24 letras al azar (120 bits) y una de control
    const digits = Array.from(random(24), (x) => x & 31);
    digits.push(luhn32(digits));
    return grouped(digits.map((d) => B32[d]).join(''));
  }
  function readRecoveryCode(text) { // admite minúsculas, espacios y las confusiones habituales; null si no lo es
    const s = String(text).toUpperCase().replace(/[\s\-–—_.]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
    if (s.length !== 25) return null;
    const digits = Array.from(s, (c) => B32.indexOf(c));
    if (digits.includes(-1) || luhn32(digits.slice(0, 24)) !== digits[24]) return null;
    return grouped(s);
  }
  /* La misma clave da los mismos bytes en Windows, Mac y móvil, que guardan las tildes de formas distintas (NFC),
   * y un código de recuperación vale igual con o sin guiones y en minúsculas. v1 no hacía nada de esto y v2 solo
   * lo primero: hay que respetarlo para poder abrir lo antiguo. */
  function passwordBytes(password, version) {
    const text = String(password);
    if (version === 1) return te.encode(text);
    return te.encode((version === 2 ? null : readRecoveryCode(text)) || text.normalize('NFC'));
  }

  // ------------------------------------------------------------------ cabecera
  function readKdf(id, p1, p2, p3, salt) {
    const ok = id === KDF_ARGON2ID
      ? p1 >= 8192 && p1 <= 2097152 && p2 >= 1 && p2 <= 20 && p3 >= 1 && p3 <= 16 && p1 * p2 <= MAX_ARGON2
      : id === KDF_PBKDF2 && p1 >= 100000 && p1 <= MAX_PBKDF2 && p2 === 0 && p3 === 0;
    if (!ok) fail('HEADER', 'derivación de clave fuera de los límites admitidos');
    return { id, p1, p2, p3, salt };
  }

  /* Lee la cabecera sin necesitar la clave. Devuelve { version, … } o lanza. `b` son los primeros bytes. */
  function parseHeader(b) {
    if (b.length < 5 || MAGIC.some((m, i) => b[i] !== m)) fail('NOT_CIPHER');
    const dv = view(b);
    const version = b[4];
    if (version === 1) {
      if (b.length < 37) fail('TRUNCATED');
      const it = dv.getUint32(5, true);
      if (it < 1000 || it > 10000000) fail('HEADER');
      return { version, id: b.slice(9, 25), kdfs: [{ id: KDF_PBKDF2, p1: it, p2: 0, p3: 0, salt: b.slice(9, 25) }], iv: b.slice(25, 37), length: 37 };
    }
    if (version === 2) {
      if (b.length < 72) fail('TRUNCATED');
      if (b[5] & ~1 || b[16] < 12 || b[16] > 24) fail('HEADER');
      const kdf = readKdf(b[6], dv.getUint32(7, true), dv.getUint32(11, true), b[15], b.slice(17, 33));
      return { version, id: kdf.salt, kdfs: [kdf], keyfile: !!(b[5] & 1), chunk: 2 ** b[16], prefix: b.slice(33, 40), commit: b.slice(40, 72), raw: b.slice(0, 72), length: 72 };
    }
    if (version !== 3) fail('VERSION');
    if (b.length < 27) fail('TRUNCATED');
    const suite = b[5];
    if ((suite !== SUITE_AES && suite !== SUITE_DOUBLE) || b[6] < 16 || b[6] > 24 || b[7] !== 0) fail('HEADER');
    const end = 27 + dv.getUint16(24, true);
    const count = b[26];
    if (b.length < end + 32) fail('TRUNCATED');
    const wrapped = 32 + overhead(suite);
    const slots = [];
    let o = 27;
    for (let i = 0; i < count; i++) {
      if (o + 3 > end) fail('HEADER');
      const type = b[o];
      const len = dv.getUint16(o + 1, true);
      const s = o + 3;
      o = s + len;
      if (o > end) fail('HEADER');
      if (type === SLOT_PASSWORD) {
        if (len !== 43 + wrapped || b[s] & ~3) fail('HEADER');
        slots.push({
          type, keyfile: !!(b[s] & NEEDS_KEYFILE), recovery: !!(b[s] & IS_RECOVERY), flags: b[s],
          kdf: readKdf(b[s + 1], dv.getUint32(s + 2, true), dv.getUint32(s + 6, true), b[s + 10], b.slice(s + 11, s + 27)),
          salt: b.slice(s + 27, s + 43), wrapped: b.slice(s + 43, o),
        });
      } else if (type === SLOT_MAILBOX) {
        if (len !== 1 + KEM_CT + wrapped || b[s] !== KEM_XWING) fail('HEADER');
        slots.push({ type, ct: b.slice(s + 1, s + 1 + KEM_CT), wrapped: b.slice(s + 1 + KEM_CT, o) });
      } // un tipo desconocido se salta: puede venir de una versión posterior y haber otra ranura que sí sirva
    }
    if (o !== end || !count) fail('HEADER');
    const kdfs = [];
    for (const s of slots) if (s.kdf && !kdfs.some((k) => sameKdf(k, s.kdf))) kdfs.push(s.kdf);
    // Cada una puede estar dentro de los límites y, entre todas, tener el equipo ocupado una hora.
    const work = (id) => kdfs.reduce((a, k) => a + (k.id !== id ? 0 : id === KDF_ARGON2ID ? k.p1 * k.p2 : k.p1), 0);
    if (work(KDF_ARGON2ID) > MAX_ARGON2 || work(KDF_PBKDF2) > MAX_PBKDF2) fail('HEADER', 'demasiadas derivaciones de clave');
    kdfs.sort((x, y) => x.p1 * x.p2 - y.p1 * y.p2); // la más barata primero: es la que se prueba antes
    return { version, suite, chunk: 2 ** b[6], id: b.slice(8, 24), slots, kdfs, raw: b.slice(0, end), mac: b.slice(end, end + 32), length: end + 32 };
  }
  const sameKdf = (a, b) => a.id === b.id && a.p1 === b.p1 && a.p2 === b.p2 && a.p3 === b.p3 && equal(a.salt, b.salt);

  /* Lo que la interfaz necesita saber antes de pedir nada. */
  async function inspect(source) {
    const src = reader(source);
    const h = parseHeader(await src.read(0, Math.min(src.size, 65600)));
    const pw = (h.slots || []).filter((s) => s.type === SLOT_PASSWORD);
    return {
      version: h.version,
      id: h.id,
      size: src.size,
      headerLength: h.length,
      double: h.suite === SUITE_DOUBLE,
      password: h.version < 3 || pw.length > 0,
      // 'siempre' si toda clave lo exige; 'a veces' si hay otra forma de abrirlo sin él
      keyfile: h.version === 2 ? (h.keyfile ? 'siempre' : '') : !pw.some((s) => s.keyfile) ? '' : pw.every((s) => s.keyfile) ? 'siempre' : 'a veces',
      recovery: pw.some((s) => s.recovery),
      mailbox: (h.slots || []).some((s) => s.type === SLOT_MAILBOX),
      kdfs: h.kdfs,
    };
  }

  // ------------------------------------------------------------------ claves internas de v3
  const info = (label, ...bytes) => concat(te.encode('CIPHER-v3/' + label), Uint8Array.of(0, ...bytes));
  const NONCE0 = new Uint8Array(12);

  function nonce(index, last) { // 11 bytes de contador y 1 que marca el último bloque
    const n = new Uint8Array(12);
    const dv = view(n);
    dv.setUint32(3, Math.floor(index / 4294967296), false);
    dv.setUint32(7, index >>> 0, false);
    n[11] = last ? 1 : 0;
    return n;
  }
  async function slotCipher(suite, slot, secret) {
    const label = slot.type === SLOT_PASSWORD ? info('password', suite, slot.flags) : info('mailbox', suite);
    const kek = await hkdf(secret, slot.salt, label, keyBytes(suite));
    const c = await cipherFor(suite, kek);
    wipe(kek);
    return c;
  }
  async function headerMac(fileKey, id, raw) {
    const k = await hkdf(fileKey, id, info('header'), 32);
    const mac = await hmac(k, raw);
    wipe(k);
    return mac;
  }
  async function payloadCipher(fileKey, id, suite) {
    const keys = await hkdf(fileKey, id, info('payload', suite), keyBytes(suite));
    const c = await cipherFor(suite, keys);
    wipe(keys);
    return c;
  }

  /* Monta la cabecera completa: el preámbulo fijo, una ranura por cada forma de abrirlo y la firma. */
  async function buildHeader(preamble, fileKey, locks) {
    const suite = preamble[5];
    const id = preamble.slice(8, 24);
    const slots = [];
    for (const lock of locks) {
      let body;
      if (lock.type === 'mailbox') {
        const { cipherText, sharedSecret } = V.xwing.encapsulate(lock.publicKey, lock._seed);
        const c = await slotCipher(suite, { type: SLOT_MAILBOX, salt: id }, sharedSecret);
        body = concat(Uint8Array.of(KEM_XWING), cipherText, await c.seal(NONCE0, preamble, fileKey));
        wipe(sharedSecret);
        slots.push(concat(Uint8Array.of(SLOT_MAILBOX), u16(body.length), body));
        continue;
      }
      const slot = { type: SLOT_PASSWORD, flags: (lock.keyfile ? NEEDS_KEYFILE : 0) | (lock.recovery ? IS_RECOVERY : 0), salt: lock._salt || random(16) };
      const secret = lock.keyfile ? concat(lock.master, lock.keyfile) : lock.master.slice();
      const c = await slotCipher(suite, slot, secret);
      wipe(secret);
      const k = lock.kdf;
      body = concat(Uint8Array.of(slot.flags, k.id), u32(k.p1), u32(k.p2), Uint8Array.of(k.p3), k.salt, slot.salt, await c.seal(NONCE0, preamble, fileKey));
      slots.push(concat(Uint8Array.of(SLOT_PASSWORD), u16(body.length), body));
    }
    if (!slots.length) fail('PARAMS');
    const area = concat(...slots);
    const raw = concat(preamble, u16(area.length), Uint8Array.of(slots.length), area);
    return concat(raw, await headerMac(fileKey, id, raw));
  }

  // ------------------------------------------------------------------ lectura de datos
  function reader(source) { // Blob, File o bytes, leídos por trozos
    if (source instanceof Uint8Array) return { size: source.length, read: async (o, n) => source.subarray(o, o + n) };
    return {
      size: source.size,
      async read(o, n) {
        try { return new Uint8Array(await source.slice(o, o + n).arrayBuffer()); } catch (e) { return fail('READ', source.name); }
      },
    };
  }
  /* Varias fuentes seguidas vistas como una sola, terminada en ceros hasta `size`. */
  function joined(parts, size) {
    const list = [];
    let at = 0;
    for (const p of parts) {
      const r = reader(p);
      if (r.size) list.push({ at, end: at + r.size, r });
      at += r.size;
    }
    return {
      size,
      async read(offset, length) {
        const out = new Uint8Array(length); // el relleno son los ceros que queden sin escribir
        let lo = 0;
        let hi = list.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].end <= offset) lo = mid + 1; else hi = mid; }
        for (let i = lo; i < list.length && list[i].at < offset + length; i++) {
          const s = list[i];
          const from = Math.max(offset, s.at);
          const to = Math.min(offset + length, s.end);
          const data = await s.r.read(from - s.at, to - from);
          if (data.length !== to - from) fail('READ');
          if (data.length === length) return data; // todo de una sola fuente: sin copias
          out.set(data, from - offset);
        }
        return out;
      },
    };
  }
  /* Tamaño con relleno (Padmé): oculta el tamaño exacto a cambio de crecer como mucho un 12 %, y menos
   * de un 3 % en ficheros grandes. */
  function paddedSize(n) {
    if (n <= MIN_CONTENT) return MIN_CONTENT;
    let e = 0;
    for (let x = n; x >= 2; x = Math.floor(x / 2)) e++;
    let s = 0;
    for (let x = e; x >= 1; x = Math.floor(x / 2)) s++;
    const grain = 2 ** (e - s);
    return Math.ceil(n / grain) * grain;
  }
  /* Recorre n tareas con varias en marcha a la vez y entrega los resultados en orden. */
  async function ordered(from, to, start, deliver) {
    const queue = [];
    let next = from;
    for (let i = from; i < to; i++) {
      while (next < to && queue.length < WIDTH) {
        const p = start(next++);
        p.catch(() => {}); // si falla una anterior, que las demás no griten
        queue.push(p);
      }
      await deliver(i, await queue.shift());
    }
  }

  // ------------------------------------------------------------------ cifrar (v3)
  /* opts:
   *   entries   [{ kind: 'note' | 'mailbox' | undefined, name, type, mtime, data: Blob | Uint8Array }]
   *   locks     [{ type: 'password', master, kdf, keyfile?, recovery? } | { type: 'mailbox', publicKey }]
   *   suite     1 | 2
   *   id        identificador público (16 bytes al azar); de él sale el sello. Si falta, se crea
   *   onChunk   async (bytes): el resultado, por trozos y en orden
   *   onProgress(hecho, total), isAborted()
   * Devuelve { id, size, check(resultado) }. check vuelve a abrir lo que se ha escrito, ya desde donde esté
   * guardado: cada clave tiene que llevar al contenido y cada bloque tiene que ser auténtico. */
  async function create(opts) {
    const suite = opts.suite || SUITE_AES;
    const aborted = opts.isAborted || (() => false);
    const id = opts.id || random(16);
    const fileKey = opts._fileKey || random(32);
    const chunkLog2 = opts._chunkLog2 || CHUNK_LOG2;
    const chunk = 2 ** chunkLog2;
    const preamble = concat(Uint8Array.from(MAGIC), Uint8Array.of(3, suite, chunkLog2, 0), id);

    const manifest = te.encode(JSON.stringify({
      c: opts.created || 0,
      e: opts.entries.map((x) => {
        const s = reader(x.data).size;
        return x.kind ? { k: x.kind, s } : { n: x.name, s, t: x.type || undefined, m: x.mtime || undefined };
      }),
    }));
    if (manifest.length > MAX_MANIFEST) fail('TOO_BIG');
    const real = 4 + manifest.length + opts.entries.reduce((a, x) => a + reader(x.data).size, 0);
    const src = joined([u32(manifest.length), manifest, ...opts.entries.map((x) => x.data)], paddedSize(real));

    const header = await buildHeader(preamble, fileKey, opts.locks);
    const cipher = await payloadCipher(fileKey, id, suite);
    await opts.onChunk(header.slice());
    const n = Math.ceil(src.size / chunk);
    await ordered(0, n, async (i) => {
      const plain = await src.read(i * chunk, Math.min(chunk, src.size - i * chunk));
      return cipher.seal(nonce(i, i === n - 1), preamble, plain);
    }, async (i, sealed) => {
      if (aborted()) fail('ABORTED');
      await opts.onChunk(sealed);
      if (opts.onProgress) opts.onProgress(Math.min((i + 1) * chunk, src.size), src.size);
    });
    return {
      id,
      size: header.length + src.size + n * overhead(suite),
      async check(result, hooks) {
        try {
          const r = reader(result);
          const h = parseHeader(await r.read(0, header.length));
          if (!equal(concat(h.raw, h.mac), header)) fail('DAMAGED', 'cabecera');
          const own = opts.locks.filter((l) => l.type !== 'mailbox');
          for (const [i, slot] of h.slots.filter((s) => s.type === SLOT_PASSWORD).entries()) {
            const secret = own[i].keyfile ? concat(own[i].master, own[i].keyfile) : own[i].master.slice();
            const found = await (await slotCipher(suite, slot, secret)).open(NONCE0, preamble, slot.wrapped);
            wipe(secret);
            if (!equal(found, fileKey)) fail('DAMAGED', 'clave');
          }
          const session = await openV3(r, h, null, { fileKey: fileKey.slice(), preamble, slot: h.slots[0] });
          await session.verify(hooks);
          session.close();
        } finally { wipe(fileKey); }
      },
    };
  }

  // ------------------------------------------------------------------ abrir
  /* creds: { masters: [{ kdf, master }], keyfile?: Uint8Array(32), mailbox?: Uint8Array(32) }
   * `masters` lleva el resultado de stretch() para cada derivación distinta que pide la cabecera.
   * Devuelve una sesión: { version, id, created, entries, read(i, onChunk), verify(), rekey(locks) }. */
  async function open(source, creds) {
    const src = reader(source);
    const h = parseHeader(await src.read(0, Math.min(src.size, 65600)));
    if (h.version === 1) return openV1(src, h, creds);
    if (h.version === 2) return openV2(src, h, creds);
    return openV3(src, h, creds);
  }

  async function unlock(h, creds) {
    const preamble = h.raw.slice(0, PREAMBLE);
    let tried = false;
    let missingKeyfile = false;
    let usedKeyfile = false;
    for (const slot of h.slots) {
      let secret = null;
      if (slot.type === SLOT_PASSWORD) {
        const m = (creds.masters || []).find((x) => sameKdf(x.kdf, slot.kdf));
        if (!m) continue;
        tried = true;
        if (slot.keyfile && !creds.keyfile) { missingKeyfile = true; continue; }
        if (slot.keyfile) usedKeyfile = true;
        secret = slot.keyfile ? concat(m.master, creds.keyfile) : m.master.slice();
      } else if (creds.mailbox) {
        tried = true;
        try { secret = V.xwing.decapsulate(slot.ct, creds.mailbox); } catch (e) { continue; } // no lo ha podido hacer ningún Cipher
      } else continue;
      const c = await slotCipher(h.suite, slot.type === SLOT_MAILBOX ? { type: slot.type, salt: h.id } : slot, secret);
      wipe(secret);
      try { return { fileKey: await c.open(NONCE0, preamble, slot.wrapped), preamble, slot }; } catch (e) { /* no es esta ranura */ }
    }
    if (missingKeyfile) fail('KEYFILE_REQUIRED');
    if (creds.mailbox && !(creds.masters || []).length) fail('BAD_MAILBOX');
    if (!tried) fail(h.slots.some((s) => s.type === SLOT_MAILBOX) ? 'MAILBOX_REQUIRED' : 'BAD_KEY');
    return fail(usedKeyfile ? 'BAD_KEY_OR_KEYFILE' : 'BAD_KEY');
  }

  // Lo que viene en un índice lo ha escrito quien sabía la clave, que no tiene por qué haber sido Cipher.
  const moment = (x) => (Math.abs(x) <= MAX_TIME && typeof x === 'number' ? Math.trunc(x) || 0 : 0);
  const wellFormed = (s) => s.replace(/\p{Cs}/gu, '\ufffd'); // medio carácter suelto no se puede guardar en UTF-8

  async function openV3(src, h, creds, known) {
    const { fileKey, preamble, slot } = known || await unlock(h, creds);
    if (!equal(await headerMac(fileKey, h.id, h.raw), h.mac)) fail('DAMAGED', 'la cabecera no coincide con su firma');
    const cipher = await payloadCipher(fileKey, h.id, h.suite);
    const over = overhead(h.suite);
    const body = src.size - h.length;
    const step = h.chunk + over;
    const n = Math.ceil(body / step);
    const lastSize = body - (n - 1) * step;
    if (n < 1 || lastSize <= over) fail('TRUNCATED');
    const total = body - n * over;

    let cache = { i: -1, data: null };
    async function block(i) {
      if (cache.i === i) return cache.data;
      const sealed = await src.read(h.length + i * step, i === n - 1 ? lastSize : step);
      let data;
      try { data = await cipher.open(nonce(i, i === n - 1), preamble, sealed); } catch (e) {
        return fail(i === n - 1 ? 'TRUNCATED' : 'DAMAGED', 'bloque ' + (i + 1) + ' de ' + n);
      }
      cache = { i, data };
      return data;
    }
    async function range(offset, length, onData, hooks) {
      if (!length) return;
      const first = Math.floor(offset / h.chunk);
      const last = Math.floor((offset + length - 1) / h.chunk);
      let done = 0;
      await ordered(first, last + 1, block, async (i, data) => {
        if (hooks && hooks.isAborted && hooks.isAborted()) fail('ABORTED');
        const from = Math.max(offset, i * h.chunk) - i * h.chunk;
        const to = Math.min(offset + length, (i + 1) * h.chunk) - i * h.chunk;
        if (to > data.length) fail('DAMAGED');
        // Quien recibe un bloque entero puede quedárselo (transferirlo): que no siga en la caché.
        if (from === 0 && to === data.length && cache.i === i) cache = { i: -1, data: null };
        await onData(data.subarray(from, to));
        done += to - from;
        if (hooks && hooks.onProgress) hooks.onProgress(done, length);
      });
    }

    // Primero el último bloque: si está en su sitio, el fichero está entero. Después, el índice.
    await block(n - 1);
    const head = [];
    await range(0, 4, (d) => { head.push(d.slice()); });
    const mlen = view(concat(...head)).getUint32(0, true);
    if (mlen > MAX_MANIFEST || 4 + mlen > total) fail('DAMAGED');
    const parts = [];
    await range(4, mlen, (d) => { parts.push(d.slice()); });
    let manifest;
    try { manifest = JSON.parse(tdIndex.decode(concat(...parts))); } catch (e) { fail('DAMAGED', 'índice ilegible'); }
    const entries = [];
    let at = 4 + mlen;
    if (!manifest || !Array.isArray(manifest.e)) fail('DAMAGED', 'índice ilegible');
    for (const e of manifest.e) {
      if (!e || !Number.isSafeInteger(e.s) || e.s < 0) fail('DAMAGED', 'índice ilegible');
      const kind = e.k === undefined || e.k === null ? '' : e.k;
      const name = kind && (e.n === undefined || e.n === null) ? '' : e.n;
      if (typeof kind !== 'string' || typeof name !== 'string') fail('DAMAGED', 'índice ilegible');
      entries.push({ kind, name: wellFormed(name), size: e.s, type: typeof e.t === 'string' ? e.t : '', mtime: moment(e.m), at });
      at += e.s;
    }
    if (paddedSize(at) !== total) fail('DAMAGED', 'el tamaño no cuadra con el índice');

    return {
      version: 3, id: h.id, created: moment(manifest.c), double: h.suite === SUITE_DOUBLE,
      openedWith: slot.type === SLOT_MAILBOX ? 'mailbox' : slot.recovery ? 'recovery' : 'password',
      entries,
      read: (i, onData, hooks) => range(entries[i].at, entries[i].size, onData, hooks),
      async verify(hooks) {
        let pos = 0;
        await range(0, total, (d) => {
          if (pos + d.length > at) for (let k = Math.max(0, at - pos); k < d.length; k++) if (d[k]) fail('DAMAGED', 'relleno');
          pos += d.length;
        }, hooks);
      },
      /* Cambia las formas de abrirlo sin tocar el contenido: devuelve la cabecera nueva, que sustituye a los
       * primeros `replaces` bytes del fichero. */
      async rekey(locks) { return { header: await buildHeader(preamble, fileKey, locks), replaces: h.length }; },
      close() { wipe(fileKey); cache = { i: -1, data: null }; },
    };
  }

  // ---- formato v2: un solo contenido, bloques con prefijo aleatorio y compromiso de clave
  async function openV2(src, h, creds) {
    if (h.keyfile && !creds.keyfile) fail('KEYFILE_REQUIRED');
    const m = (creds.masters || []).find((x) => sameKdf(x.kdf, h.kdfs[0]));
    if (!m) fail('BAD_KEY');
    const salt = h.keyfile ? creds.keyfile : h.kdfs[0].salt;
    const commit = await hmac(await hkdf(m.master, salt, te.encode('CIPHER-v2/commit'), 32), h.raw.slice(0, 40));
    if (!equal(commit, h.commit)) fail(h.keyfile ? 'BAD_KEY_OR_KEYFILE' : 'BAD_KEY');
    const cipher = await aes(await hkdf(m.master, salt, te.encode('CIPHER-v2/enc'), 32));
    const n2 = (i, flag) => { const x = new Uint8Array(12); x.set(h.prefix); view(x).setUint32(7, i, false); x[11] = flag; return x; };
    const mlen = src.size >= 76 ? view((await src.read(72, 4)).slice()).getUint32(0, true) : 0;
    if (mlen <= TAG || mlen > 65552 || 76 + mlen + TAG > src.size) fail('TRUNCATED');
    let meta;
    try { meta = JSON.parse(td.decode(await cipher.open(n2(0, 2), h.raw, await src.read(76, mlen)))); } catch (e) { fail('DAMAGED'); }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) fail('DAMAGED');
    const start = 76 + mlen;
    const body = src.size - start;
    const step = h.chunk + TAG;
    const n = Math.ceil(body / step);
    const isText = meta.t === 'text';
    const entry = { kind: isText ? 'note' : '', name: isText ? '' : wellFormed((typeof meta.n === 'string' && meta.n) || 'descifrado'), size: body - n * TAG, type: typeof meta.m === 'string' ? meta.m : '', mtime: moment(meta.d) };
    const read = (_i, onData, hooks) => {
      let done = 0;
      return ordered(0, n, async (i) => {
        const sealed = await src.read(start + i * step, Math.min(step, body - i * step));
        try { return await cipher.open(n2(i + 1, i === n - 1 ? 1 : 0), h.raw, sealed); } catch (e) { return fail(i === n - 1 ? 'TRUNCATED' : 'DAMAGED', 'bloque ' + (i + 1) + ' de ' + n); }
      }, async (_n, data) => {
        if (hooks && hooks.isAborted && hooks.isAborted()) fail('ABORTED');
        await onData(data);
        done += data.length;
        if (hooks && hooks.onProgress) hooks.onProgress(done, entry.size);
      });
    };
    if (typeof meta.s === 'number' && meta.s !== entry.size) fail('TRUNCATED');
    return { version: 2, id: h.id, created: 0, openedWith: 'password', entries: [entry], read, verify: (hooks) => read(0, () => {}, hooks), close() {} };
  }

  // ---- formato v1: todo en un bloque, PBKDF2
  async function openV1(src, h, creds) {
    const m = (creds.masters || []).find((x) => sameKdf(x.kdf, h.kdfs[0]));
    if (!m) fail('BAD_KEY');
    if (src.size < 37 + TAG) fail('TRUNCATED');
    if (src.size > 2 ** 31 - 1) fail('TOO_BIG');
    let plain;
    try { plain = await (await aes(m.master)).open(h.iv, new Uint8Array(0), await src.read(37, src.size - 37)); } catch (e) {
      if (e instanceof CipherError) throw e;
      fail('BAD_KEY');
    }
    // Los ficheros llevaban delante su nombre (longitud de 2 bytes); los mensajes, nada. No hay marca que los
    // distinga: se decide por el sitio del que viene (creds.legacyText) y, si no cuadra, se trata como texto.
    let entry = { kind: 'note', name: '', size: plain.length, type: '', mtime: 0 };
    if (!creds.legacyText && plain.length >= 2) {
      const len = view(plain).getUint16(0, true);
      if (len > 0 && plain.length >= 2 + len) {
        try { entry = { kind: '', name: td.decode(plain.subarray(2, 2 + len)), size: plain.length - 2 - len, type: '', mtime: 0 }; plain = plain.slice(2 + len); } catch (e) { /* era texto */ }
      }
    }
    const read = async (_i, onData, hooks) => { await onData(plain.slice()); if (hooks && hooks.onProgress) hooks.onProgress(plain.length, plain.length); };
    return { version: 1, id: h.id, created: 0, openedWith: 'password', entries: [entry], read, verify: async () => {}, close() { wipe(plain); } };
  }

  // ------------------------------------------------------------------ mensajes de texto y enlaces
  const ARMOR = ['-----BEGIN CIPHER MESSAGE-----', '-----END CIPHER MESSAGE-----'];
  function toBase64(b) {
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const toBase64Url = (b) => toBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  function fromBase64(text) { // estándar o de enlace, con o sin relleno; null si no lo es
    const s = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    if (!/^[A-Za-z0-9+/]+$/.test(s) || s.length % 4 === 1) return null;
    try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch (e) { return null; }
  }
  function armor(b) {
    return ARMOR[0] + '\n' + (toBase64(b).match(/.{1,64}/g) || []).join('\n') + '\n' + ARMOR[1];
  }
  /* Busca algo cifrado dentro de un texto pegado: un mensaje con sus líneas BEGIN/END (aunque lleve otra cosa
   * alrededor o marcas de respuesta de correo), un enlace, o el Base64 a secas. Devuelve los bytes o null. */
  function findMessage(text) {
    const t = String(text);
    const isCipher = (b) => (b && b.length > 5 && MAGIC.every((m, i) => b[i] === m) ? b : null);
    const a = t.indexOf(ARMOR[0]);
    if (a >= 0) {
      const z = t.indexOf(ARMOR[1], a);
      const inner = t.slice(a + ARMOR[0].length, z < 0 ? undefined : z);
      return isCipher(fromBase64(inner.replace(/^[>\s|]+/gm, '')));
    }
    const link = t.match(/#m=([A-Za-z0-9_-]+)/);
    if (link) return isCipher(fromBase64(link[1]));
    const s = t.trim();
    return s.length > 60 && /^QkNQS/.test(s) ? isCipher(fromBase64(s)) : null;
  }

  // ------------------------------------------------------------------ buzones (X25519 + ML-KEM-768)
  /* Ficha pública de un buzón: versión, tipo, clave pública y nombre. Cabe en un enlace. */
  function mailboxCard(publicKey, name) { // un nombre que no quepa se corta: más vale eso que un enlace que nadie pueda usar
    const n = te.encode(name);
    let z = Math.min(n.length, MAX_CARD_NAME);
    while (z < n.length && (n[z] & 0xc0) === 0x80) z--; // sin partir una letra
    return concat(Uint8Array.of(1, KEM_XWING), publicKey, n.subarray(0, z));
  }
  function readMailboxCard(b) {
    if (!b || b.length < 1218 || b.length > 1218 + MAX_CARD_NAME || b[0] !== 1 || b[1] !== KEM_XWING) return null;
    try {
      const publicKey = b.slice(2, 1218);
      V.xwing.encapsulate(publicKey); // si la clave no vale, mejor saberlo aquí que después de elegir qué mandar
      return { publicKey, name: td.decode(b.subarray(1218)) };
    } catch (e) { return null; }
  }
  function newMailbox() { const seed = random(32); return { seed, publicKey: V.xwing.keygen(seed).publicKey }; }
  const mailboxPublicKey = (seed) => V.xwing.keygen(seed).publicKey;

  // ------------------------------------------------------------------ autocomprobación
  /* Compara este navegador con resultados conocidos, calculados con la implementación en Python. */
  async function selfTest(kat) {
    const out = [];
    const check = async (name, fn) => {
      let ok = false;
      let error = '';
      try { ok = !!(await fn()); } catch (e) { error = String((e && (e.detail || e.message)) || e); }
      out.push({ name, ok, error });
    };
    const x = (o) => { const r = {}; for (const k in o) r[k] = typeof o[k] === 'string' ? unhex(o[k]) : o[k]; return r; };
    const collect = async (session, i) => { const p = []; await session.read(i, (d) => { p.push(d.slice()); }); return concat(...p); };
    const unlockWith = async (c, extra) => {
      const b = fromBase64(c.blob);
      const masters = [];
      const h = parseHeader(b);
      if (c.pw) for (const kdf of h.kdfs) masters.push({ kdf, master: await stretch(kdf, c.pw, h.version) });
      return open(b, Object.assign({ masters, keyfile: c.keyfile ? unhex(c.keyfile) : null, mailbox: c.seed ? unhex(c.seed) : null, legacyText: true }, extra));
    };
    const rejects = async (code, fn) => { try { await fn(); return false; } catch (e) { return e.code === code; } };
    const a = x(kat.aead);
    await check('AES-256-GCM', async () => equal(await (await aes(a.key)).seal(a.nonce, a.aad, a.pt), a.aes));
    await check('ChaCha20-Poly1305', async () => equal(await (await chacha(a.key)).seal(a.nonce, a.aad, a.pt), a.chacha));
    const k = x(kat.hkdf);
    await check('HKDF y HMAC con SHA-256', async () => equal(await hkdf(k.ikm, k.salt, k.info, 32), k.out) && equal(await hmac(k.ikm, k.info), k.mac));
    await check('Argon2id', async () => { const g = kat.argon2id; return equal(await stretch({ id: 2, p1: g.m, p2: g.t, p3: g.p, salt: unhex(g.salt) }, g.pw), unhex(g.out)); });
    await check('PBKDF2', async () => { const g = kat.pbkdf2; return equal(await stretch({ id: 1, p1: g.c, salt: unhex(g.salt) }, g.pw), unhex(g.out)); });
    for (const c of kat.files) {
      await check(c.name, async () => {
        const s = await unlockWith(c);
        await s.verify();
        return hex(await collect(s, c.entry || 0)) === c.content;
      });
    }
    const last = kat.files[kat.files.length - 1];
    await check('Rechaza una clave incorrecta', () => rejects('BAD_KEY', () => unlockWith(Object.assign({}, last, { pw: last.pw + 'x' }))));
    await check('Detecta un byte cambiado', () => {
      const b = fromBase64(last.blob);
      b[b.length - 40] ^= 1;
      return rejects('TRUNCATED', () => unlockWith(Object.assign({}, last, { blob: toBase64(b) })));
    });
    return out;
  }

  root.Cipher = {
    LEVELS, RECOVERY_KDF, CipherError, MESSAGES,
    parseHeader, inspect, stretch, create, open, selfTest,
    newRecoveryCode, readRecoveryCode,
    armor, findMessage, toBase64, toBase64Url, fromBase64,
    newMailbox, mailboxPublicKey, mailboxCard, readMailboxCard,
    sha256, digestOf, paddedSize, random, hex, unhex, concat, wipe,
    backend: () => ({ nativo: !!subtle, chacha: nativeChacha }),
  };
})(typeof self !== 'undefined' ? self : globalThis);
