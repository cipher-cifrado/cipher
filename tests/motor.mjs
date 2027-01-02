/* Usa el motor de la aplicación (src/engine.js) fuera del navegador, para las pruebas cruzadas con cipher.py.
 * Lee por la entrada estándar una lista de órdenes en JSON y escribe una lista de resultados. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.includes('--sin-nativo')) globalThis.CIPHER_FORCE_JS = true;
for (const f of ['vendor/core.min.js', 'vendor/pq.min.js', 'src/engine.js']) vm.runInThisContext(readFileSync(join(root, f), 'utf8'), { filename: f });
const C = globalThis.Cipher;
const fast = (salt) => ({ id: 2, p1: 8192, p2: 1, p3: 1, salt }); // derivación barata, solo para pruebas

async function creds(o, h) {
  const masters = [];
  if (o.password !== undefined) for (const kdf of h.kdfs) masters.push({ kdf, master: await C.stretch(kdf, o.password, h.version) });
  return { masters, keyfile: o.keyfile ? await C.sha256(new Uint8Array(readFileSync(o.keyfile))) : null, mailbox: o.seed ? C.unhex(o.seed) : null, legacyText: !!o.legacyText };
}
async function locks(list) {
  const salt = C.random(16);
  const out = [];
  for (const l of list) {
    if (l.card) { out.push({ type: 'mailbox', publicKey: C.readMailboxCard(C.fromBase64(l.card)).publicKey }); continue; }
    const kdf = l.level ? { ...C.LEVELS[l.level].kdf, salt } : l.recovery ? { ...C.RECOVERY_KDF, salt: C.random(16) } : fast(salt);
    out.push({ type: 'password', kdf, master: await C.stretch(kdf, l.password, 3), recovery: !!l.recovery, keyfile: l.keyfile ? await C.sha256(new Uint8Array(readFileSync(l.keyfile))) : null });
  }
  return out;
}
const actions = {
  async create(o) {
    const parts = [];
    const entries = o.entries.map((e) => ({ ...e, data: e.path ? new Blob([readFileSync(e.path)]) : new TextEncoder().encode(e.text) }));
    const r = await C.create({ entries, suite: o.suite, locks: await locks(o.locks), created: o.created || 0, _chunkLog2: o.chunkLog2, onChunk: async (c) => { parts.push(Buffer.from(c)); } });
    const b = Buffer.concat(parts);
    writeFileSync(o.out, b);
    await r.check(new Uint8Array(b));
    return { size: r.size, real: b.length };
  },
  async open(o) {
    const src = o.blob ? new Blob([readFileSync(o.path)]) : new Uint8Array(readFileSync(o.path));
    const h = C.parseHeader(new Uint8Array(readFileSync(o.path)));
    const s = await C.open(src, await creds(o, h));
    await s.verify();
    const files = [];
    for (let i = 0; i < s.entries.length; i++) {
      const p = [];
      await s.read(i, (d) => { p.push(Buffer.from(d)); });
      const e = s.entries[i];
      const data = Buffer.concat(p);
      if (o.dir) writeFileSync(join(o.dir, String(i)), data);
      files.push({ kind: e.kind, name: e.name, size: e.size, type: e.type, mtime: e.mtime, sha: C.hex(await C.sha256(new Uint8Array(data))) });
    }
    return { version: s.version, created: s.created, openedWith: s.openedWith, files };
  },
  async rekey(o) {
    const old = new Uint8Array(readFileSync(o.path));
    const s = await C.open(old, await creds(o, C.parseHeader(old)));
    const { header, replaces } = await s.rekey(await locks(o.locks));
    writeFileSync(o.out, Buffer.concat([Buffer.from(header), Buffer.from(old.subarray(replaces))]));
    return {};
  },
  async inspect(o) { const i = await C.inspect(new Uint8Array(readFileSync(o.path))); return { ...i, id: C.hex(i.id), kdfs: i.kdfs.length }; },
  /* Cambia bytes al azar y comprueba que jamás se entrega un contenido distinto del original. */
  async fuzz(o) {
    const good = new Uint8Array(readFileSync(o.path));
    const c = await creds(o, C.parseHeader(good));
    const original = await C.open(good, c);
    const want = [];
    for (let i = 0; i < original.entries.length; i++) await original.read(i, (d) => { want.push(Buffer.from(d)); });
    const ref = Buffer.concat(want).toString('hex') + JSON.stringify(original.entries);
    const codes = {};
    let wrong = 0;
    const total = o.all ? good.length * 8 : o.times;
    for (let t = 0; t < total; t++) {
      let b = good.slice();
      if (o.all) b[t >> 3] ^= 1 << (t & 7);
      else {
        const kind = t % 4;
        const at = Math.floor(Math.random() * b.length);
        if (kind === 0) b[at] ^= 1 + Math.floor(Math.random() * 255);
        else if (kind === 1) b = b.slice(0, at);
        else if (kind === 2) b = C.concat(b, C.random(1 + Math.floor(Math.random() * 40)));
        else { const n = Math.floor(Math.random() * 64); b = C.concat(b.slice(0, at), b.slice(Math.min(b.length, at + n))); if (b.length === good.length) continue; }
      }
      try {
        const s = await C.open(b, c);
        await s.verify();
        const got = [];
        for (let i = 0; i < s.entries.length; i++) await s.read(i, (d) => { got.push(Buffer.from(d)); });
        if (Buffer.concat(got).toString('hex') + JSON.stringify(s.entries) !== ref) wrong++;
        codes.ABIERTO = (codes.ABIERTO || 0) + 1;
      } catch (e) {
        const k = e instanceof C.CipherError ? e.code : 'EXCEPCION ' + e.message;
        codes[k] = (codes[k] || 0) + 1;
      }
    }
    return { wrong, codes };
  },
  async selftest() { return C.selfTest(JSON.parse(readFileSync(join(root, 'src/kat.json'), 'utf8'))); },
  async text(o) {
    const b = new Uint8Array(readFileSync(o.path));
    const armor = C.armor(b);
    const eq = (x) => !!x && Buffer.from(x).equals(Buffer.from(b));
    return {
      armor,
      ok: [armor, 'Hola,\n\n' + armor + '\n\nUn saludo', armor.split('\n').map((l) => '> ' + l).join('\r\n'), C.toBase64(b), 'https://x/#m=' + C.toBase64Url(b), '  ' + C.toBase64Url(b) + '\n'].map((t) => eq(C.findMessage(t))),
      no: ['hola', 'QkNQ', '', '-----BEGIN CIPHER MESSAGE-----\n%%%\n-----END CIPHER MESSAGE-----'].map((t) => C.findMessage(t) === null),
    };
  },
  async digest(o) { return C.hex(await C.digestOf(new Blob([readFileSync(o.path)]))); },
  async card(o) { return o.list.map((c) => !!C.readMailboxCard(C.fromBase64(c))); },
  /* Cifra muchas veces de todas las formas y cuenta si alguna pareja de clave y nonce sale dos veces: no puede pasar nunca. */
  async nonces(o) {
    const seen = new Set();
    let n = 0;
    const real = crypto.subtle.encrypt;
    const names = new WeakMap();
    const imported = crypto.subtle.importKey;
    const note = (key, iv) => { n++; seen.add(names.get(key) + Buffer.from(iv).toString('hex')); };
    crypto.subtle.importKey = async function importKey(f, raw, ...rest) { const k = await imported.call(this, f, raw, ...rest); names.set(k, Buffer.from(raw).toString('hex')); return k; };
    crypto.subtle.encrypt = function encrypt(a, k, d) { if (a.name === 'AES-GCM') note(k, a.iv); return real.call(this, a, k, d); };
    try {
      const list = [...await locks([{ password: 'uno' }, { password: 'dos', recovery: true }])];
      list.push({ ...list[0], keyfile: C.random(32) });
      const box = C.newMailbox().publicKey;
      const id = C.random(16);
      for (let i = 0; i < o.times; i++) {
        const all = i % 10 ? list : [...list, { type: 'mailbox', publicKey: box }, { type: 'mailbox', publicKey: box }];
        const parts = [];
        await C.create({ entries: [{ name: 'a', data: new Uint8Array(i % 10 ? 9 : 200000) }], suite: 1 + (i % 2), locks: all, id: i % 3 ? undefined : id, _chunkLog2: 16, onChunk: async (c) => { parts.push(c.slice()); } });
        const s = await C.open(C.concat(...parts), { masters: [list[0]] });
        for (let j = 0; j < 3; j++) await s.rekey(all);
      }
    } finally { crypto.subtle.encrypt = real; crypto.subtle.importKey = imported; }
    return { n, distinct: seen.size };
  },
  async codes(o) { return { read: o.list.map((c) => C.readRecoveryCode(c)), made: Array.from({ length: 200 }, () => C.newRecoveryCode()) }; },
  async sizes(o) { return o.list.map((n) => C.paddedSize(n)); },
  async mailbox(o) { const m = C.newMailbox(); return { seed: C.hex(m.seed), card: C.toBase64Url(C.mailboxCard(m.publicKey, o.name)) }; },
};

const orders = JSON.parse(readFileSync(0, 'utf8'));
const results = [];
for (const o of orders) {
  try { results.push(await actions[o.do](o)); } catch (e) { results.push({ error: e.code || String(e.stack || e) }); }
}
process.stdout.write(JSON.stringify(results));
