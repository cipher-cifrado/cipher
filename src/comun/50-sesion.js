/* ---------- Abrir algo con lo que se tenga a mano ---------- */
/* Prueba las derivaciones de la cabecera, de la más barata a la más cara, y abre con la primera que sirva. */
async function openWith(motor, item, cred, cache, task, onKey) { // cred: { key, keyfile, mailbox }
  const base = { keyfile: cred.keyfile || null, mailbox: cred.mailbox || null, legacyText: !!item.message };
  const attempt = (masters) => motor.call('open', { source: item.file, creds: Object.assign({ masters }, base) });
  if (item.info.mailbox && cred.mailbox) {
    try { return await attempt([]); } catch (e) { if (e.code !== 'BAD_MAILBOX' || !item.info.password || !cred.key) throw e; }
  }
  if (!item.info.kdfs.length) throw new C.CipherError('MAILBOX_REQUIRED');
  let error = null;
  for (const kdf of item.info.kdfs) {
    const id = [item.info.version, kdf.id, kdf.p1, kdf.p2, kdf.p3, C.hex(kdf.salt)].join();
    if (!cache.has(id)) { onKey(stretchTime(kdf)); cache.set(id, await stretch(kdf, cred.key, item.info.version, task)); }
    try { return Object.assign(await attempt([{ kdf, master: cache.get(id) }]), { lock: { kdf, master: cache.get(id).slice() } }); } catch (e) {
      if (!['BAD_KEY', 'BAD_KEY_OR_KEYFILE', 'KEYFILE_REQUIRED'].includes(e.code)) throw e;
      if (!error || e.code !== 'BAD_KEY') error = e;
    }
  }
  throw error;
}

