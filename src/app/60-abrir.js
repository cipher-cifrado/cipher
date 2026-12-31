/* ---------- Abrir ---------- */
/* Prueba la clave tal cual y, si parece una frase de Cipher copiada de otra manera, también como se escribió. */
async function openForgiving(motor, item, cred, caches, task) { // caches: una por cada clave que se prueba
  const phrase = asPhrase(cred.key);
  let used = cred.key;
  const p = await openWith(motor, item, cred, caches[0], task, (ms) => progress.key(ms)).catch((e) => {
    if (e.code !== 'BAD_KEY' || !phrase) throw e;
    used = phrase;
    return openWith(motor, item, Object.assign({}, cred, { key: phrase }), caches[1], task, (ms) => progress.key(ms));
  });
  p.key = p.openedWith === 'password' ? used : ''; // para volver a cifrarlo igual
  return p;
}
async function openNow() {
  const items = sealedItems();
  const key = ui.clave.value;
  const task = startTask();
  const caches = [new Map(), new Map()];
  const motor = task.motor();
  const packages = [];
  const failed = [];
  const kdfs = items[0].info.kdfs;
  progress.start(items[0].info.id, kdfs.length ? stretchTime(kdfs[kdfs.length - 1]) : 1, items.reduce((a, i) => a + i.file.size, 0));
  try {
    const onlyBox = items.every((i) => i.info.mailbox && !i.info.password);
    if (onlyBox && !S.mailbox) await unlockMailbox(S.mailboxFile, key, task);
    const cred = { key, keyfile: S.keyfile && S.keyfile.digest, mailbox: S.mailbox && S.mailbox.seed };
    for (const [i, item] of items.entries()) {
      task.check();
      progress.id = item.info.id;
      try {
        const p = await openForgiving(motor, item, cred, caches, task);
        p.item = item;
        p.notes = [];
        for (const [k, e] of p.entries.entries()) if (e.kind === 'note') p.notes.push(await (await entryBlob(motor, p.sid, k)).text());
        // Hasta aquí ya se sabe que la clave es buena y que el fichero está completo. Si no es enorme, se repasa entero.
        if (item.file.size < 1.5e8) { await motor.call('verify', { sid: p.sid }, { progress: (d, t) => progress.data('Comprobando que nadie lo ha tocado', d, t, (i + d / t) / items.length) }); p.verified = true; }
        packages.push(p);
      } catch (e) {
        if (e.code === 'ABORTED' || items.length === 1) throw e;
        failed.push({ item, error: e });
      }
    }
    if (!packages.length) throw failed[0].error;
    if (S.session) S.session.motor.close();
    task.motors.delete(motor);
    S.session = { motor, packages, failed, key, keyfile: S.keyfile };
    endTask();
    const box = packages.length === 1 && packages[0].entries.length === 1 && packages[0].entries[0].kind === 'mailbox';
    if (box) { await adoptMailbox(packages[0]); return; }
    if (packages.length === 1 && packages[0].entries.length === 1 && packages[0].entries[0].kind === 'backup') { const given = S.given; S.given = []; await showIndex(packages[0], given); return; }
    if (S.given.length) { // se llamaba «indice.enc», pero no era el de una copia
      const rest = S.given;
      S.given = [];
      closeSession();
      await addFiles(rest);
      openNow();
      return;
    }
    renderOpened();
  } catch (e) {
    task.cancel();
    endTask();
    show('inicio');
    render();
    if (e.code === 'ABORTED') return;
    const hints = { BAD_KEY: 'Revisa mayúsculas, espacios y el idioma del teclado.', BAD_KEY_OR_KEYFILE: 'El fichero llave tiene que ser exactamente el mismo: una foto reenviada o editada ya no sirve.', MEMORY: 'Cierra otras pestañas o prueba en un ordenador.' };
    showError(e, { text: hints[e.code] || '' });
    if (/^BAD_KEY/.test(e.code)) { ui.clave.focus(); ui.clave.select(); }
  } finally { for (const c of caches) for (const m of c.values()) C.wipe(m); }
}

/* ---------- Lo que había dentro ---------- */
function renderOpened() {
  const s = S.session;
  const files = s.packages.flatMap((p) => p.entries.map((e, index) => ({ p, e, index })).filter((x) => x.e.kind === '')).map((x) => ({ sid: x.p.sid, index: x.index, name: x.e.name.replace(HIDDEN, '') || 'sin nombre', size: x.e.size, mtime: x.e.mtime, p: x.p }));
  s.files = files;
  const notes = s.packages.flatMap((p) => p.notes);
  const main = el('div', { class: 'principal resultado' });
  const verified = s.packages.every((p) => p.verified);
  const created = s.packages.length === 1 && s.packages[0].created;
  const viaCode = s.packages.some((p) => p.openedWith === 'recovery');
  const viaBox = s.packages.some((p) => p.openedWith === 'mailbox');
  main.append(el('div', null, el('h2', { id: 't-resultado', tabindex: '-1', text: 'Abierto' }),
    el('p', { class: 'entrada', text: (verified ? 'Está entero y nadie lo ha modificado.' : 'Está completo. Cada fichero se comprueba al guardarlo.') + (created ? ' Se cifró el ' + dateTime(created) + '.' : '') + (viaCode ? ' Lo has abierto con el código de recuperación: puedes ponerle ahora una clave nueva.' : '')
      + (viaBox ? ' Lo pudo mandar cualquiera que tuviese el enlace de tu buzón: si importa quién ha sido, pregúntaselo por otro camino.' : '') })));

  for (const f of s.failed) main.append(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: baseName(f.item.path) + ': ' }), f.error.message)));

  for (const text of notes) {
    main.append(block(files.length ? el('h3', { text: 'Nota' }) : null, el('div', { class: 'nota', tabindex: '0', text: text }),
      el('div', { class: 'fila' }, button('Copiar', () => copy(text, true), { class: files.length ? 'b chico' : 'b principal-b', icon: 'copiar' }), files.length ? null : button('Guardar como .txt', () => saveBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'mensaje.txt'), { icon: 'guardar' }))));
  }
  if (files.length) main.append(filesBlock(files, s));

  const old = s.packages.some((p) => p.version < 3);
  const actions = [];
  if (s.packages.length === 1 && s.packages[0].canRekey) actions.push(button('Cambiar la clave', () => changeKey(s.packages[0]), { icon: 'llave' }));
  if (files.reduce((a, f) => a + f.size, 0) < 1e9) actions.push(button('Modificar y volver a cifrar', () => reuse(false), { icon: 'editar' }));
  if (!verified) actions.push(button('Comprobar todo el contenido', verifyAll, { icon: 'bien' }));
  if (old) main.append(block(el('h3', { text: 'Está en un formato anterior' }), el('p', { text: 'Se abre sin problema, pero el formato actual protege más la clave y oculta el tamaño. Puedes volver a cifrarlo con la misma clave.' }), button('Pasarlo al formato actual', () => reuse(true))));
  main.append(block(el('div', { class: 'fila' }, actions, button('Cerrar y borrar de la pantalla', () => startOver(), null))));

  const first = s.packages[0];
  $('#v-resultado').replaceChildren(main, receipt(first.id, null, s.packages.length > 1 ? 'La matrícula del primero de los ' + s.packages.length + '.' : 'La matrícula de este cifrado, la misma que salió al cifrarlo.'));
  show('resultado');
  focusTitle('t-resultado');
}

function filesBlock(files, s) {
  const total = files.reduce((a, f) => a + f.size, 0);
  const many = files.length > 1;
  const row = (f) => {
    const pv = previewKind(f.name, f.size);
    const cut = f.name.lastIndexOf('/');
    const warn = PROGRAMS.has(extension(f.name));
    return el('li', null, el('span', { class: warn ? 'ojo' : '' }, icon(warn ? 'aviso' : 'fichero')),
      el('div', { class: 'nombre' }, el('span', { text: baseName(f.name), title: f.name }), warn ? el('small', { class: 'ojo', text: 'Puede ejecutar programas. Ábrelo solo si te fías de quien lo manda.' }) : cut > 0 ? el('small', { text: f.name.slice(0, cut) }) : null),
      el('span', { class: 'cuanto', text: bytes(f.size) }),
      pv && many ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Ver ' + baseName(f.name), title: 'Ver sin guardar', onclick: () => preview(files.indexOf(f)) }, icon('ver')) : null,
      many ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Guardar ' + baseName(f.name), title: 'Guardar', onclick: () => saveOne(f) }, icon('guardar')) : null);
  };
  const list = el('ul', { class: 'lista' }, files.slice(0, 300).map(row), files.length > 300 ? el('li', { class: 'ayuda', text: 'y ' + (files.length - 300) + ' más, que salen al guardar todo' }) : null);
  const save = many
    ? [window.showDirectoryPicker ? button('Guardar todo en una carpeta', () => saveAll(true), { class: 'b principal-b', icon: 'carpeta' }) : null, total < 2e9 ? button('Descargar todo (.zip)', () => saveAll(false), { class: window.showDirectoryPicker ? 'b' : 'b principal-b', icon: 'guardar' }) : null]
    : [button('Guardar', () => saveOne(files[0]), { class: 'b principal-b', icon: 'guardar' }), previewKind(files[0].name, files[0].size) ? button('Ver sin guardar', () => preview(0), { icon: 'ver' }) : null];
  if (many && files.some(Thumbs.possible)) { // con fotos o vídeos, en miniatura
    s.browser = { copy: { old: [], name: 'Todo' }, session: s, entries: files, files: [], look: s.browser && s.browser.look, thumbs: s.browser && s.browser.thumbs };
    return el('div', { class: 'bloque' }, explorer(s.browser).node, el('div', { class: 'fila' }, save), el('p', { class: 'ayuda', text: 'Lo que guardes quedará en tu equipo sin cifrar.' }));
  }
  return block(el('h3', { text: many ? plural(files.length, 'fichero', 'ficheros') + ', ' + bytes(total) : 'Un fichero' }), list, el('div', { class: 'fila' }, save),
    el('p', { class: 'ayuda', text: 'Lo que guardes quedará en tu equipo sin cifrar.' }));
}

/* Una tarea sobre lo que está abierto (un paquete o una copia), con su pantalla de progreso, que al acabar vuelve. */
async function during(title, size, work, done, s = S.session) {
  const small = size < 3e7;
  if (!small) { S.task = { cancel() { s.motor.close(); } }; show('proceso'); progress.start(s.copy ? s.copy.id : s.packages[0].id, 1, size); progress.phase(title); }
  try {
    const r = await work((d, t) => { if (!small) progress.data(title, d, t, t ? d / t : 1); });
    if (done) toast(done);
    return r;
  } catch (e) {
    if (e.code === 'ABORTED' && s.copy) { s.motor = new Motor(true); toast('Cancelado.'); return null; }
    if (e.code === 'ABORTED') { startOver(); toast('Cancelado. El paquete se ha cerrado.'); return null; }
    toast(explain(e));
    return null;
  } finally { if (!small) { endTask(); if (s.copy && !s.loose) show('copias'); else if (S.session) show('resultado'); } }
}
/* Lee un fichero de lo que está abierto. En una copia cada uno está en su .enc: se abre, se lee y se cierra. */
async function reading(s, f, work) {
  if (!s.copy) return work(f.sid, f.index);
  const p = await s.copy.open(s.motor, f.name, { file: f.enc, size: f.size, mtime: f.mtime });
  try { return await work(p.sid, 0); } finally { if (!s.motor.closed) await s.motor.call('close', { sid: p.sid }); }
}
async function saveOne(f, s = S.session) {
  const name = f.as || baseName(f.name);
  if (f.size > BIG && window.showSaveFilePicker) {
    const handle = await showSaveFilePicker({ suggestedName: safePart(name) }).catch((e) => { if (e.name !== 'AbortError') toast(explain(e)); return null; });
    if (!handle) return;
    await during('Guardando ' + name, f.size, async (tick) => {
      const sink = new FileSink(handle);
      try { await reading(s, f, (sid, index) => s.motor.call('read', { sid, index }, { chunk: (c) => sink.write(c), progress: tick })); await sink.finish(); } catch (e) { await sink.abort(); throw e; }
    }, 'Guardado.', s);
    return;
  }
  const blob = await during('Preparando ' + name, f.size, (tick) => reading(s, f, (sid, index) => entryBlob(s.motor, sid, index, 'application/octet-stream', tick)), '', s);
  if (blob) saveBlob(blob, name);
}
async function saveAll(toFolder) {
  const s = S.session;
  let dir = null;
  if (toFolder) { dir = await showDirectoryPicker({ id: 'cipher', mode: 'readwrite' }).catch(() => null); if (!dir) return; }
  const total = s.files.reduce((a, f) => a + f.size, 0);
  const name = safePart(baseName(s.packages[0].item.path).replace(/(\.html?)?(\.enc)?$/i, '')) || 'contenido';
  const failed = await during('Guardando', total, (tick) => saveMany(s.motor, s.files, dir, name, tick));
  if (failed && failed.length) ask('No se ha podido guardar todo', [failures('Faltan estos:', failed), el('p', { text: 'Los demás están en la carpeta. Prueba a guardar estos de uno en uno.' })], [{ label: 'Entendido', value: null, main: true }]);
  else if (failed && dir) toast('Guardado en la carpeta.');
}
function failures(title, list) { // [{ path, error }]
  return el('div', { class: 'aviso' }, el('p', null, el('strong', { text: title })), el('ul', null, list.slice(0, 20).map((f) => el('li', { text: f.path + ': ' + explain(f.error) })), list.length > 20 ? el('li', { text: 'y ' + nf(list.length - 20, 0) + ' más' }) : null));
}
async function verifyAll() {
  const s = S.session;
  const total = s.packages.reduce((a, p) => a + p.item.file.size, 0);
  const ok = await during('Comprobando', total, async (tick) => {
    let before = 0;
    for (const p of s.packages) { await s.motor.call('verify', { sid: p.sid }, { progress: (d) => tick(before + d, total) }); before += p.item.file.size; p.verified = true; }
    return true;
  });
  if (ok) renderOpened();
}

/* ---------- Ver sin guardar ---------- */
async function preview(index, s = S.session, files = s.files) {
  const f = files[index];
  const d = $('#visor');
  const pv = previewKind(f.name, f.size);
  const seen = files.map((x, i) => (previewKind(x.name, x.size) ? i : -1)).filter((i) => i >= 0);
  const at = seen.indexOf(index);
  const go = (n) => preview(seen[(at + n + seen.length) % seen.length], s, files);
  const area = el('div', { class: 'lienzo' }, el('p', { class: 'ayuda', text: 'Descifrando…' }));
  const focused = d.open && document.activeElement.getAttribute('aria-label');
  const arrow = (name, label, n) => (seen.length > 1 ? el('button', { type: 'button', class: 'redondo', 'aria-label': label, onclick: () => go(n) }, icon(name)) : null);
  d.replaceChildren(el('div', null, el('header', null, el('h2', { id: 't-visor', text: baseName(f.name) }), arrow('atras', 'Anterior', -1), arrow('sigue', 'Siguiente', 1),
    el('button', { type: 'button', class: 'redondo', 'aria-label': 'Guardar', onclick: () => saveOne(f, s) }, icon('guardar')),
    s === S.copy && !f.as ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Eliminar', title: 'Eliminar', onclick: () => { d.close(); removeFiles(s, [f.name]); } }, icon('papelera')) : null, el('button', { type: 'button', class: 'redondo', 'aria-label': 'Cerrar', autofocus: true, onclick: () => d.close() }, icon('quitar'))), area));
  d.onkeydown = (e) => { if (seen.length > 1 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.target.tagName !== 'VIDEO') go(e.key === 'ArrowRight' ? 1 : -1); };
  if (!d.open) d.showModal(); else ($(`[aria-label="${focused}"]`, d) || $('[aria-label=Cerrar]', d)).focus();
  let url = '';
  d.onclose = () => { if (url) URL.revokeObjectURL(url); d.replaceChildren(); };
  try {
    const blob = await reading(s, f, (sid, index) => entryBlob(s.motor, sid, index, pv.type));
    if (!area.isConnected) return;
    if (pv.kind === 'texto') {
      const text = new TextDecoder().decode(await blob.slice(0, 2e6).arrayBuffer());
      area.replaceChildren(el('pre', { tabindex: '0', text: text + (blob.size > 2e6 ? '\n\n[Sigue. Guárdalo para verlo entero.]' : '') }));
      return;
    }
    url = URL.createObjectURL(blob);
    const node = pv.kind === 'imagen' ? el('img', { src: url, alt: baseName(f.name) }) : pv.kind === 'pdf' ? el('iframe', { src: url, title: baseName(f.name) }) : el(pv.kind, { src: url, controls: true });
    node.onerror = () => area.replaceChildren(el('p', { text: 'Este navegador no sabe enseñar este tipo de fichero. Guárdalo y ábrelo con su programa.' }));
    area.replaceChildren(node);
  } catch (e) { area.replaceChildren(el('p', { text: explain(e) })); }
}

/* ---------- Cambiar la clave ---------- */
async function changeKey(p) {
  const fields = keyFields('nueva', 'Clave nueva');
  const keyfile = p.item.info.keyfile && p.openedWith === 'password' ? S.session.keyfile : null;
  onEnter(fields.inputs, () => $('#ventana .principal-b').click());
  const v = await ask('Cambiar la clave', [el('p', { text: 'El contenido no se vuelve a cifrar: solo cambia la cerradura. Las copias que ya existan se seguirán abriendo con la clave de antes. Si alguien ha podido verla, es mejor «Modificar y volver a cifrar».' }),
    p.item.info.keyfile ? el('p', { text: keyfile ? 'Seguirá haciendo falta el fichero llave «' + keyfile.name + '».' : 'Ya no hará falta el fichero llave.' }) : '',
    p.item.info.recovery ? el('p', { text: 'El código de recuperación que tenía dejará de servir.' }) : '', ...fields.nodes],
    [{ label: 'Cambiar la clave', value: 'ok', main: true, check: () => fields.valid() }, { label: 'Dejarlo como está', value: null }]);
  if (v !== 'ok') return;
  const s = S.session;
  const task = startTask();
  const level = C.LEVELS[p.double ? 'maximo' : 'alto'];
  try {
    progress.start(p.id, stretchTime(level.kdf), 0);
    const { locks, code } = await makeLocks(fields.key, fields.recovery, level, task, keyfile);
    const { header, replaces } = await s.motor.call('rekey', { sid: p.sid, locks });
    const blob = new Blob([header, p.item.file.slice(replaces)], { type: 'application/octet-stream' });
    const probe = task.motor(); // y se comprueba que la clave nueva abre
    const o = await probe.call('open', { source: blob, creds: { masters: [locks[0]], keyfile: keyfile && keyfile.digest } });
    await probe.call('close', { sid: o.sid });
    probe.close();
    const onlyText = !p.entries.some((e) => e.kind === '');
    S.result = { kind: 'cifrado', outputs: [{ id: p.id, blob, name: baseName(p.item.path).replace(/\.enc$/i, '') }], code, key: fields.key, phrase: false, message: onlyText && p.item.message, files: 0, keyfile, to: null, when: Date.now(), rekeyed: true };
    endTask();
    renderSealed();
    $('#t-resultado').textContent = 'Clave cambiada';
    $('#v-resultado .entrada').textContent = 'Guarda este fichero antes de borrar el antiguo: hasta entonces lo necesita. El nuevo solo se abre con la clave nueva.';
  } catch (e) {
    task.cancel();
    endTask();
    show('resultado');
    if (e.code !== 'ABORTED') toast(explain(e));
  }
}

/* Devuelve lo abierto al formulario, con la misma clave: para cambiar algo o para pasarlo al formato actual. */
async function reuse(now) {
  const s = S.session;
  const items = [];
  const read = await during('Leyendo', s.files.reduce((a, f) => a + f.size, 0), async () => {
    for (const f of s.files) items.push({ id: ++counter, path: f.name, info: null, file: new File([await entryBlob(s.motor, f.sid, f.index)], baseName(f.name), { lastModified: f.mtime || Date.now() }) });
    return true;
  });
  if (!read) return;
  const p = s.packages[0];
  const text = s.packages.flatMap((x) => x.notes).join('\n\n');
  startOver();
  S.items = items;
  S.keyfile = p.key ? s.keyfile : null;
  if (s.packages.length === 1 && !p.item.message) S.name = baseName(p.item.path).replace(/\.(enc|html?)$/i, '');
  ui.texto.value = text;
  ui.maximo.checked = !!p.double;
  ui.clave.value = p.key;
  render();
  ui.repite.value = p.key;
  renderKey();
  renderAction();
  if (now) await encryptNow();
  else { toast(p.key ? 'Cambia lo que quieras. La clave es la misma.' : 'Cambia lo que quieras y ponle una clave.'); ui.texto.focus(); }
}
