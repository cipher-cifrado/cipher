/* ---------- La pantalla «Copias» ---------- */
const canCopy = !!window.showDirectoryPicker;
const draft = {}; // lo elegido para una copia nueva: { source, dest }
function closeCopy() {
  if (!S.copy) return;
  S.copy.copy.wipe();
  S.copy.motor.close();
  S.copy = null;
}
const pickFolder = (id, mode) => showDirectoryPicker({ id, mode }).catch((e) => { if (e.name !== 'AbortError') toast(explain(e)); return null; });

/* La carpeta de una copia: la elegida, o la única copia que haya dentro. */
async function findCopy(dir) {
  if (await hasFile(dir, INDEX) || /^Copia de /.test(dir.name)) return dir;
  const inside = [];
  for await (const h of dir.values()) if (h.kind === 'directory' && await hasFile(h, INDEX)) inside.push(h);
  if (inside.length === 1) return inside[0];
  if (!inside.length) throw new C.CipherError('NOT_COPY');
  const v = await ask('¿Qué copia?', [], inside.map((h) => ({ label: h.name, value: h })));
  if (!v) throw new C.CipherError('ABORTED');
  return v;
}
/* Los originales no pueden acabar en la carpeta que se sube, ni la copia dentro de lo que se copia. */
async function folderProblem(source, dest) {
  if (await source.isSameEntry(dest)) return 'Has elegido la misma carpeta en los dos sitios. La copia tiene que ir en otra.';
  if (await source.resolve(dest)) return 'La copia iría dentro de la carpeta que quieres proteger. Elige otra fuera de ella.';
  if (await dest.resolve(source)) return 'La carpeta que quieres proteger está dentro de la de destino. Si esa carpeta se sube a la nube, tus originales ya se están subiendo sin cifrar. Sácala de ahí o elige otro destino.';
  return '';
}

async function renderCopies() {
  const box = $('#v-copias');
  if (S.copy) { renderCopy(); return; }
  const main = el('div', { class: 'principal resultado' });
  const aside = el('aside', { class: 'comprobante solo-ancho' }, Seal.of(S.nextId, 0), el('h3', { text: 'Lo que ya hay no se vuelve a cifrar' }), el('p', { class: 'ayuda', text: 'La primera vez se cifra todo. Después, solo lo nuevo y lo que haya cambiado.' }));
  main.append(el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: 'Copia cifrada de una carpeta' }),
    el('p', { class: 'entrada', text: 'Tú sigues usando tu carpeta de siempre. Cuando quieras, Cipher deja en otra una copia cifrada, por ejemplo en la que sincroniza Google Drive. No ocurre solo: hay que pulsar «Actualizar».' })));
  if (!canCopy) {
    main.append(block(el('h3', { text: 'Las copias se hacen con Chrome o Edge, en un ordenador' }), el('p', { text: 'Este navegador no deja trabajar con carpetas. Lo que sí puedes hacer aquí es abrir lo que haya en una copia:' }),
      el('ol', { class: 'pasos' }, el('li', { text: 'Descarga «indice.enc» y ábrelo en «Cifrar o abrir». Verás la lista de tus ficheros y cómo se llama cada uno en la copia.' }), el('li', { text: 'Descarga el que quieras y ábrelo desde esa misma lista.' }))));
    box.replaceChildren(main, aside);
    return;
  }
  const known = await rememberedCopies();
  if (S.copy) return; // se ha abierto una mientras se leía
  if (known.length) {
    main.append(block(el('h3', { text: 'Tus copias' }), el('ul', { class: 'lista' }, known.map((r) => el('li', null, Seal.of(C.unhex(r.id), 1, 'mini'),
      el('div', { class: 'nombre' }, el('span', { text: r.name }), el('small', { text: 'En «' + r.dest.name + '». ' + (r.updated ? 'Al día el ' + dateTime(r.updated) + '.' : 'Sin terminar.') })),
      button('Actualizar', () => updateKnown(r), { class: 'b chico' }), button('Abrir', () => openKnown(r.dest, r.source), { class: 'b chico' }),
      el('button', { type: 'button', class: 'redondo', 'aria-label': 'Olvidar la copia de ' + r.name, title: 'Quitar de esta lista. La copia no se borra', onclick: async () => { await forgetCopy(r.id); renderCopies(); toast('Quitada de la lista. La copia sigue en su carpeta.'); } }, icon('quitar')))))));
  }

  const problem = el('p', { class: 'ayuda ojo', role: 'alert' });
  const names = { source: el('p'), dest: el('p') };
  const chosen = async () => {
    names.source.replaceChildren(draft.source ? el('b', { text: draft.source.name }) : el('span', { class: 'ayuda', text: 'Por ejemplo, tus fotos.' }));
    names.dest.replaceChildren(draft.dest ? el('b', { text: draft.dest.name }) : el('span', { class: 'ayuda', text: 'Por ejemplo, «Mi unidad» de Google Drive.' }), draft.dest && draft.source ? el('span', { class: 'ayuda', text: ' Dentro se creará «Copia de ' + draft.source.name + '».' }) : '');
    problem.textContent = draft.source && draft.dest ? await folderProblem(draft.source, draft.dest) : '';
  };
  const choose = (what, id, mode) => async () => { const d = await pickFolder(id, mode); if (d) { draft[what] = d; chosen(); } };
  const fields = keyFields('clave-copia', 'Clave');
  const hidden = el('input', { type: 'checkbox', role: 'switch', checked: true });
  const start = async () => {
    if (!draft.source || !draft.dest) { problem.textContent = !draft.source ? 'Falta elegir qué carpeta quieres proteger.' : 'Falta elegir dónde dejar la copia.'; return; }
    if (await folderProblem(draft.source, draft.dest)) { chosen(); return; }
    if (fields.valid() && await strongEnough(fields.key, fields.createPhrase)) newCopy(draft.source, draft.dest, fields.key, fields.recovery, hidden.checked);
  };
  onEnter(fields.inputs, start);
  main.append(el('form', { class: 'bloque', novalidate: true, onsubmit: (e) => e.preventDefault() }, el('h3', { text: known.length ? 'Otra copia' : 'Empezar una copia' }),
    el('div', { class: 'eleccion' }, button('Qué proteger', choose('source', 'origen', 'read'), { icon: 'carpeta' }), names.source, button('Dónde dejarla', choose('dest', 'destino', 'readwrite'), { icon: 'carpeta' }), names.dest), problem,
    ...fields.nodes,
    el('div', { class: 'todo' }, el('label', { class: 'palanca' }, hidden, el('span', { class: 'riel' }), el('b', { text: 'Ocultar los nombres' })),
      el('p', { class: 'ayuda', text: 'Activado, en la copia no se ven los nombres de tus ficheros y los encuentras desde aquí o con el índice. Desactivado, se ven, como «Playa.jpg.enc», y es más cómodo buscarlos desde el móvil.' })),
    button('Hacer la copia', start, { class: 'b principal-b' })),
  block(el('h3', { text: '¿Ya tienes una copia?' }), el('p', { text: 'Ábrela para buscar un fichero o recuperarlos todos, también en otro ordenador.' }), button('Abrir una copia', async () => {
    const d = await pickFolder('destino', 'readwrite');
    if (d) try { await openKnown(await findCopy(d), null); } catch (e) { if (e.code !== 'ABORTED') toast(explain(e)); }
  }, { icon: 'carpeta' })));
  box.replaceChildren(main, aside);
  chosen();
}

/* ---------- Lo que hace cada botón ---------- */
async function askCopyKey(name, label, prepare) {
  const key = el('input', { type: 'password', id: 'pide-copia', autofocus: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const note = el('p', { class: 'ayuda ojo', role: 'alert' });
  onEnter([key], () => $('#ventana .principal-b').click());
  const v = await ask('Copia de ' + name, [el('div', null, el('label', { for: 'pide-copia', text: 'Su clave' }), el('div', { class: 'campo' }, key)), note], [{ label, value: 'ok', main: true, check: async () => {
    if (!key.value) { note.textContent = 'Falta la clave.'; key.focus(); return false; }
    const error = await prepare();
    note.textContent = error;
    return !error;
  } }, { label: 'Cancelar', value: null }]);
  return v === 'ok' ? key.value : '';
}
async function permission(handle, mode, what) {
  try { return await allow(handle, mode) ? '' : 'Sin permiso para usar la carpeta ' + what + ' no se puede seguir.'; } catch (e) { return explain(e); }
}
async function updateKnown(r) {
  const denied = await permission(r.source, 'read', 'original');
  if (denied) { toast(denied); return; }
  const key = await askCopyKey(r.name, 'Actualizar', () => permission(r.dest, 'readwrite', 'de la copia'));
  if (key) withCopy(r.dest, r.source, key, true);
}
async function openKnown(dest, source) {
  const key = await askCopyKey(dest.name.replace(/^Copia de /, ''), 'Abrir', () => permission(dest, 'readwrite', 'de la copia'));
  if (key) withCopy(dest, source, key, false);
}
/* Toda tarea con una copia pasa por aquí: pantalla de progreso, errores y vuelta. */
async function copyTask(work) {
  const task = startTask();
  try { return await work(task); } catch (e) {
    task.cancel();
    if (e.code !== 'ABORTED') toast(e.code === 'BAD_KEY' ? 'Esa no es la clave de esta copia.' : e.name === 'NotFoundError' ? 'No encuentro la carpeta. Puede que se haya movido o que falte conectar el disco.' : explain(e));
    return null;
  } finally {
    endTask();
    for (const m of task.motors) m.close();
    await renderCopies();
    show('copias');
    focusTitle('t-copias');
  }
}
const openedCopy = (copy, extra) => { closeCopy(); S.copy = Object.assign({ copy, motor: new Motor(true), files: [], query: '' }, extra); };
async function finishUpdate(copy, task) {
  const report = await copy.update(task);
  await rememberCopy(copy);
  return report;
}
function withCopy(dest, source, key, update) {
  return copyTask(async (task) => {
    progress.start(S.nextId, stretchTime(C.LEVELS.alto.kdf), 0);
    const copy = await FolderCopy.load(dest, key, task);
    copy.source = source;
    openedCopy(copy, { phrase: false });
    if (update) S.copy.report = await finishUpdate(copy, task);
  });
}
function newCopy(source, parent, key, recovery, hidden) {
  return copyTask(async (task) => {
    const name = 'Copia de ' + source.name;
    const own = parent.name === name;
    if (!own && await hasFolder(parent, name) && await hasFile(await parent.getDirectoryHandle(name), INDEX) || own && await hasFile(parent, INDEX)) throw Object.assign(new Error('Ahí ya hay una copia de «' + source.name + '». Ábrela con «Abrir una copia» para ponerla al día.'), { code: 'EXISTS' });
    const id = C.random(16);
    progress.start(id, stretchTime(C.LEVELS.alto.kdf), 0);
    const { locks, code } = await makeLocks(key, recovery, C.LEVELS.alto, task);
    const copy = new FolderCopy({ id, name: source.name, source, hidden, locks, dest: own ? parent : await parent.getDirectoryHandle(name, { create: true }) });
    openedCopy(copy, { code, key });
    delete draft.source;
    delete draft.dest;
    S.copy.report = await finishUpdate(copy, task);
  });
}
async function hasFolder(dir, name) { try { await dir.getDirectoryHandle(name); return true; } catch (e) { return false; } }

/* ---------- Una copia abierta ---------- */
function failures(title, list) {
  return el('div', { class: 'aviso' }, el('p', null, el('strong', { text: title })), el('ul', null, list.slice(0, 20).map((f) => el('li', { text: f.path + ': ' + explain(f.error) })), list.length > 20 ? el('li', { text: 'y ' + (list.length - 20) + ' más' }) : null));
}
function renderCopy() {
  const s = S.copy;
  const c = s.copy;
  const r = s.report;
  const main = el('div', { class: 'principal resultado' });
  const count = plural(c.files.size, 'fichero', 'ficheros') + ', ' + bytes(c.size);
  let title = 'Copia de ' + c.name;
  let text = count + '. ' + (c.updated ? 'Al día el ' + dateTime(c.updated) + '.' : 'Sin terminar.');
  if (r) {
    title = r.stopped ? 'Copia a medias' : r.failed.length ? 'Copia hecha, con avisos' : 'Copia al día';
    text = r.stopped ? 'Lo que ya está cifrado se queda. La próxima vez seguirá por donde iba.'
      : (r.done ? plural(r.done, 'fichero cifrado y comprobado', 'ficheros cifrados y comprobados') + ' ahora (' + bytes(r.bytes) + ').' : 'No había nada nuevo.') + (r.same ? ' ' + plural(r.same, 'ya estaba', 'ya estaban') + '.' : '');
  }
  main.append(el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: title }), el('p', { class: 'entrada', text })));
  if (r && r.failed.length) main.append(failures('No se han podido copiar:', r.failed));
  if (s.checked) main.append(s.checked.length ? failures('Estos no están bien:', s.checked) : el('p', { text: 'Comprobada: todos los ficheros se abren y nadie los ha tocado.' }));
  if (c.rebuilt) main.append(el('p', { class: 'ayuda', text: 'Faltaba el índice y Cipher lo ha rehecho a partir de los ficheros.' + (c.partial ? ' Lo que se añada desde ahora se abrirá solo con la clave que acabas de escribir.' : '') }));

  if (r && s.key) {
    const secret = secretBox(s.key, 'la clave');
    main.append(block(el('h3', { text: 'Guarda la clave' }), el('p', { text: 'Cipher no la recuerda, y sin ella la copia no se puede abrir. Mejor en papel o en otro sitio que no sea esa misma carpeta.' }), secret.box,
      el('div', { class: 'fila' }, secret.buttons, button('Imprimir hoja de recuperación', () => printCopySheet(s), { class: 'b chico', icon: 'imprimir' })),
      s.code ? el('p', { text: 'Y este es su código de recuperación. No se volverá a mostrar:' }) : null, s.code ? el('div', { class: 'codigo', text: s.code }) : null));
  }

  const first = !(r && s.key); // lo primero que se querrá hacer, salvo que haya que guardar la clave
  main.append(block(el('div', { class: 'fila' },
    c.source ? button('Actualizar la copia', async () => {
      const denied = await permission(c.source, 'read', 'original');
      if (denied) toast(denied); else copyTask(async (task) => { s.checked = null; s.report = await finishUpdate(c, task); });
    }, { class: first ? 'b principal-b' : 'b', icon: 'carpeta' }) : button('Elegir la carpeta original y actualizar', async () => {
      const d = await pickFolder('origen', 'read');
      if (!d) return;
      const problem = await folderProblem(d, c.dest);
      if (problem) { toast(problem); return; }
      c.source = d;
      copyTask(async (task) => { s.report = await finishUpdate(c, task); });
    }, { icon: 'carpeta' }),
    c.files.size ? button('Recuperarlo todo', async () => {
      const d = await pickFolder('recuperar', 'readwrite');
      if (!d) return;
      copyTask(async (task) => { s.checked = null; s.report = null; const failed = await c.all(task, d); if (failed.length) s.checked = failed; else toast('Recuperado en «' + d.name + '», sin cifrar.'); });
    }, { icon: 'guardar' }) : null,
    c.files.size ? button('Comprobar que todo se abre', () => copyTask(async (task) => { s.report = null; s.checked = await c.all(task, null); }), { icon: 'bien' }) : null,
    button('Cerrar', () => { closeCopy(); renderCopies(); show('copias'); }, null))), copyList(s));

  if (r && r.gone.length) {
    main.append(block(el('h3', { text: plural(r.gone.length, 'fichero ya no está', 'ficheros ya no están') + ' en tu carpeta' }), el('p', { text: 'En la copia se conserva todo, por si algo se borró sin querer: ' + listed(r.gone.slice(0, 3).map(baseName).concat(r.gone.length > 3 ? ['otros ' + nf(r.gone.length - 3, 0)] : [])) + '.' }),
      button(r.gone.length === 1 ? 'Quitarlo de la copia' : 'Quitarlos de la copia', async () => {
        const v = await ask('¿Quitarlos de la copia?', [el('p', { text: 'Se borrarán ' + plural(r.gone.length, 'fichero cifrado', 'ficheros cifrados') + '. Desde aquí no se puede deshacer.' })], [{ label: 'Dejarlos', value: null, main: true }, { label: 'Quitarlos', value: 'ok' }]);
        if (v !== 'ok') return;
        try { await c.remove(r.gone); r.gone = []; toast('Quitados.'); } catch (e) { toast(explain(e)); }
        renderCopy();
      }, { class: 'b chico' })));
  }
  $('#v-copias').replaceChildren(main, receipt(c.id, null, 'El sello de esta copia. Está en «' + c.dest.name + '».'));
}

/* Lista con buscador. En una copia abierta deja ver y guardar; desde el índice suelto dice qué .enc hay que bajar. */
function copyList(s) {
  const all = [...s.copy.files].map(([name, f]) => ({ name, size: f.size, mtime: f.mtime, enc: f.file })).sort((a, b) => byName.compare(a.name, b.name));
  const list = el('ul', { class: 'lista' });
  const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const search = el('input', { type: 'text', id: 'busca', placeholder: 'Buscar por nombre o carpeta', 'aria-label': 'Buscar en la copia', autocomplete: 'off', spellcheck: 'false' });
  const row = (f, i) => {
    const cut = f.name.lastIndexOf('/');
    const name = baseName(f.name).replace(HIDDEN, '');
    return el('li', null, el('span', null, icon('fichero')), el('div', { class: 'nombre' }, el('span', { text: name, title: f.name }), el('small', { text: s.loose ? baseName(f.enc) : cut > 0 ? f.name.slice(0, cut) : dateTime(f.mtime) })), el('span', { class: 'cuanto', text: bytes(f.size) }),
      s.loose ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Copiar el nombre que tiene ' + name + ' en la copia', title: 'Copiar su nombre en la copia', onclick: () => copy(baseName(f.enc)) }, icon('copiar'))
        : [previewKind(f.name, f.size) ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Ver ' + name, title: 'Ver sin guardar', onclick: () => preview(i, s) }, icon('ver')) : null,
          el('button', { type: 'button', class: 'redondo', 'aria-label': 'Guardar ' + name, title: 'Guardar', onclick: () => saveOne(f, s) }, icon('guardar'))]);
  };
  const fill = () => {
    s.query = search.value;
    const words = plain(search.value).split(/\s+/).filter(Boolean);
    s.files = words.length ? all.filter((f) => { const t = plain(f.name); return words.every((w) => t.includes(w)); }) : all;
    list.replaceChildren(...s.files.slice(0, 100).map(row), ...(s.files.length > 100 ? [el('li', { class: 'ayuda', text: 'y ' + nf(s.files.length - 100, 0) + ' más. Busca para encontrarlos.' })] : !s.files.length ? [el('li', { class: 'ayuda', text: all.length ? 'Nada con ese nombre.' : 'Todavía no hay nada.' })] : []));
  };
  search.value = s.query;
  search.oninput = fill;
  fill();
  return block(el('h3', { text: 'Lo que hay en la copia' }), all.length > 8 ? el('div', { class: 'todo' }, search) : null, list);
}

function printCopySheet(s) {
  S.result = { outputs: [{ id: s.copy.id, name: s.copy.dest.name }], folder: true, key: s.key, phrase: !!asWords(s.key), code: s.code, when: s.copy.updated || Date.now() };
  try { printSheet(); } finally { S.result = null; }
}

/* ---------- El índice abierto suelto, sin la carpeta (en el móvil) ---------- */
async function showIndex(p) {
  const copy = FolderCopy.parse(await (await entryBlob(S.session.motor, p.sid, 0)).text());
  S.session.index = { copy, loose: true, files: [], query: '' };
  renderIndex();
}
function renderIndex() {
  const s = S.session.index;
  const main = el('div', { class: 'principal resultado' }, el('div', null, el('h2', { id: 't-resultado', tabindex: '-1', text: 'Copia de ' + s.copy.name }),
    el('p', { class: 'entrada', text: 'Esto es el índice: dice cómo se llama cada fichero en la copia. Busca el que quieras, copia su nombre, descárgalo y ábrelo aquí mismo sin volver a escribir la clave.' })),
  button('Abrir uno descargado', () => $('#entrada-copia').click(), { class: 'b principal-b', icon: 'fichero' }), copyList(s), block(button('Cerrar y borrar de la pantalla', () => startOver(), null)));
  $('#v-resultado').replaceChildren(main, receipt(s.copy.id, null, 'El sello de esta copia.'));
  show('resultado');
  focusTitle('t-resultado');
}
async function openFromIndex(files) {
  const s = S.session;
  if (!s || !s.index) return;
  const packages = [];
  const failed = [];
  for (const file of files) {
    const item = { path: file.name, file };
    try {
      const p = await s.motor.call('open', { source: file, creds: { masters: s.index.copy.locks } });
      await s.motor.call('verify', { sid: p.sid });
      packages.push(Object.assign(p, { item, notes: [], key: '', verified: true }));
    } catch (e) { failed.push({ item, error: e.code === 'BAD_KEY' ? new C.CipherError('NOT_THIS_COPY') : e }); }
  }
  if (!packages.length) { toast(failed[0].error.message); return; }
  s.packages = packages;
  s.failed = failed;
  renderOpened();
}
