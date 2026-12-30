/* ---------- La pantalla «Copias» ----------
 * S.copy, mientras hay una abierta: { copy, motor, files, query, report, gone, checked, key, code, stale, auto, watch,
 * veiled }. `auto` es que se quiere vigilar la carpeta; `watch`, que se está vigilando. */
const canCopy = !!window.showDirectoryPicker;
const draft = {}; // lo elegido para una copia nueva: { source, dest }
function closeCopy() {
  const s = S.copy;
  if (!s) return;
  S.copy = null;
  stopWatch(s);
  const end = () => { s.copy.wipe(); s.motor.close(); };
  if (s.copy.turn) s.copy.turn.then(end); else end(); // si estaba escribiendo, que antes deje el índice bien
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
  if (await hasFile(source, INDEX)) return '«' + source.name + '» ya es una copia cifrada. Aquí hay que elegir la carpeta con tus ficheros normales.';
  if (await source.resolve(dest)) return 'La copia iría dentro de la carpeta que quieres proteger. Elige otra fuera de ella.';
  if (await dest.resolve(source)) return 'La carpeta que quieres proteger está dentro de la de destino. Si esa carpeta se sube a la nube, tus originales ya se están subiendo sin cifrar. Sácala de ahí o elige otro destino.';
  return '';
}
const copyName = (dir) => 'Copia de ' + dir.name;

async function renderCopies() {
  const box = $('#v-copias');
  if (S.copy) { renderCopy(); return; }
  const main = el('div', { class: 'principal resultado' });
  const aside = el('aside', { class: 'comprobante solo-ancho' }, Seal.of(S.nextId, 0), el('h3', { text: 'De la copia no se pierde nada' }), el('p', { class: 'ayuda', text: 'Si borras un fichero de tu carpeta, la copia lo conserva. Y si lo cambias, o metes otro con el mismo nombre, guarda también el de antes.' }));
  main.append(el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: 'Copia cifrada de una carpeta' }),
    el('p', { class: 'entrada', text: 'Tú sigues usando tu carpeta de siempre, sin cifrar. Cipher deja en otra una copia cifrada, por ejemplo en la que sincroniza Google Drive. La primera vez lo cifra todo; después, solo lo nuevo y lo que haya cambiado.' })));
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
      el('div', { class: 'nombre' }, el('span', { text: r.name }), el('small', { text: 'En «' + r.dest.name + '». ' + (r.updated ? 'Actualizada el ' + dateTime(r.updated) + '.' : 'Sin terminar.') })),
      button('Actualizar', () => updateKnown(r), { class: 'b chico' }), button('Abrir', () => openKnown(r.dest, r.source, r), { class: 'b chico' }),
      el('button', { type: 'button', class: 'redondo', 'aria-label': 'Olvidar la copia de ' + r.name, title: 'Quitar de esta lista. La copia no se borra', onclick: async () => { await forgetCopy(r.id); renderCopies(); toast('Quitada de la lista. La copia sigue en su carpeta.'); } }, icon('quitar')))))));
  } else if (!canRemember) {
    main.append(el('div', { class: 'aviso suave' }, el('p', { text: 'Has abierto Cipher desde el disco, así que no recordará tus copias. Cualquier otra página guardada en tu ordenador podría usar ese acceso para leer tu carpeta.' }),
      el('p', null, 'La próxima vez pulsa «Abrir una copia», aquí abajo, o usa ', el('a', { href: APP_URL, target: '_blank', rel: 'noopener noreferrer', text: 'Cipher en la web' }), ', que sí las recuerda.')));
  }

  const problem = el('p', { class: 'ayuda ojo', role: 'alert' });
  const names = { source: el('p'), dest: el('p') };
  const chosen = async () => {
    names.source.replaceChildren(...(draft.source ? [el('b', { text: draft.source.name }), el('span', { class: 'ayuda', text: ' Se queda como está, sin cifrar.' })] : [el('span', { class: 'ayuda', text: 'La carpeta con tus ficheros. Por ejemplo, tus fotos.' })]));
    names.dest.replaceChildren(...(draft.dest ? [el('b', { text: draft.dest.name }), draft.source ? el('span', { class: 'ayuda', text: ' Dentro se creará «' + copyName(draft.source) + '», cifrada.' }) : ''] : [el('span', { class: 'ayuda', text: 'Por ejemplo, «Mi unidad» de Google Drive.' })]));
    problem.textContent = draft.source && draft.dest ? await newProblem(draft.source, draft.dest) : '';
  };
  const choose = (what, id, mode) => async () => { const d = await pickFolder(id, mode); if (d) { draft[what] = d; chosen(); } };
  const fields = keyFields('clave-copia', 'Clave');
  const hidden = el('input', { type: 'checkbox', role: 'switch', checked: true });
  const start = async () => {
    if (!draft.source || !draft.dest) { problem.textContent = !draft.source ? 'Falta elegir qué carpeta quieres proteger.' : 'Falta elegir dónde dejar la copia.'; return; }
    if (await newProblem(draft.source, draft.dest)) { chosen(); return; }
    if (fields.valid() && await strongEnough(fields.key, fields.createPhrase)) newCopy(draft.source, draft.dest, fields.key, fields.recovery, hidden.checked);
  };
  onEnter(fields.inputs, start);
  main.append(el('form', { class: 'bloque', novalidate: true, onsubmit: (e) => e.preventDefault() }, el('h3', { text: known.length ? 'Otra copia' : 'Empezar una copia' }),
    el('div', { class: 'eleccion' }, button('Qué proteger', choose('source', 'origen', 'read'), { icon: 'carpeta' }), names.source, button('Dónde dejarla', choose('dest', 'destino', 'readwrite'), { icon: 'carpeta' }), names.dest), problem,
    ...fields.nodes,
    el('div', { class: 'todo' }, el('label', { class: 'palanca' }, hidden, el('span', { class: 'riel' }), el('b', { text: 'Ocultar los nombres' })),
      el('p', { class: 'ayuda', text: 'Activado, en la copia no se ven los nombres de tus ficheros y los encuentras desde aquí o con el índice. Desactivado, se ven, como «Playa.jpg.enc», y es más cómodo buscarlos desde el móvil.' })),
    button('Hacer la copia', start, { class: 'b principal-b' })),
  block(el('h3', { text: '¿Ya tienes una copia?' }), el('p', { text: 'Ábrela para buscar un fichero o recuperarlos todos, también en otro ordenador. Y si has movido alguna de las dos carpetas o les has cambiado el nombre.' }), button('Abrir una copia', async () => {
    const d = await pickFolder('destino', 'readwrite');
    if (d) try {
      const dest = await findCopy(d);
      let r = null;
      for (const x of await rememberedCopies()) if (await x.dest.isSameEntry(dest)) r = x;
      await openKnown(dest, r && r.source, r);
    } catch (e) { if (e.code !== 'ABORTED') toast(explain(e)); }
  }, { icon: 'carpeta' })));
  box.replaceChildren(main, aside);
  chosen();
}
/* Lo que impide empezar una copia nueva ahí. */
const newProblem = (source, dest) => whyNot(source, dest).catch(explain);
async function whyNot(source, dest) {
  const problem = await folderProblem(source, dest);
  if (problem) return problem;
  const own = dest.name === copyName(source);
  if (!own && await hasFile(dest, INDEX)) return '«' + dest.name + '» es la copia de otra carpeta. Elige la carpeta en la que está, no la copia.';
  let there = own ? dest : null;
  if (!own) try { there = await dest.getDirectoryHandle(copyName(source)); } catch (e) { /* no hay ninguna */ }
  if (there && (await new FolderCopy({ dest: there }).names()).size) return 'Ahí ya hay una «' + there.name + '». Si es la de esta carpeta, ábrela más abajo, en «Abrir una copia», y actualízala. Si es la de otra que se llama igual, elige otro sitio. Y si ya no la quieres, bórrala antes.';
  return '';
}

/* ---------- Lo que hace cada botón ---------- */
async function askCopyKey(name, label, prepare, wrong) {
  const key = el('input', { type: 'password', id: 'pide-copia', autofocus: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const eye = button('Ver', () => { key.type = key.type === 'password' ? 'text' : 'password'; eye.lastChild.textContent = key.type === 'text' ? 'Ocultar' : 'Ver'; key.focus(); }, { class: 'b texto' });
  const note = el('p', { class: 'ayuda ojo', role: 'alert', text: wrong || '' });
  onEnter([key], () => $('#ventana .principal-b').click());
  const v = await ask('Copia de ' + name, [el('div', null, el('label', { for: 'pide-copia', text: 'Su clave' }), el('div', { class: 'campo' }, key, eye)), note], [{ label, value: 'ok', main: true, check: async () => {
    if (!key.value) { note.textContent = 'Falta la clave.'; key.focus(); return false; }
    const error = prepare ? await prepare() : '';
    note.textContent = error;
    return !error;
  } }, { label: 'Cancelar', value: null }]);
  return v === 'ok' ? key.value : '';
}
/* Pide la clave las veces que haga falta. `run` devuelve 'BAD_KEY' si no era esa. */
async function withKey(name, label, prepare, run) {
  for (let wrong = ''; ; wrong = 'Esa no es la clave de esta copia. Revisa mayúsculas, espacios y el idioma del teclado.') {
    const key = await askCopyKey(name, label, prepare, wrong);
    if (!key || await run(key) !== 'BAD_KEY') return;
  }
}
async function permission(handle, mode, what) {
  try { return await allow(handle, mode) ? '' : 'Sin permiso para usar la carpeta ' + what + ' no se puede seguir.'; } catch (e) { return explain(e); }
}
async function updateKnown(r) {
  const denied = await permission(r.source, 'read', 'original');
  if (denied) { toast(denied); return; }
  withKey(r.name, 'Actualizar', () => permission(r.dest, 'readwrite', 'de la copia'), (key) => withCopy(r.dest, r.source, key, true, r));
}
async function openKnown(dest, source, r) {
  if (r && r.watch) await permission(source, 'read', 'original'); // si no lo da, se podrá elegir otra vez
  return withKey(r ? r.name : dest.name.replace(/^Copia de /, ''), 'Abrir', () => permission(dest, 'readwrite', 'de la copia'), (key) => withCopy(dest, source, key, false, r));
}

/* Toda tarea con una copia pasa por aquí: pantalla de progreso, errores y vuelta. */
async function copyTask(work) {
  const task = startTask();
  progress.start(S.copy ? S.copy.copy.id : S.nextId, 1, 0);
  progress.phase('Un momento');
  let result = null;
  try { result = await work(task); } catch (e) {
    task.cancel();
    if (e.code === 'BAD_KEY') result = 'BAD_KEY';
    else if (e.code !== 'ABORTED') toast(e.name === 'NotFoundError' ? 'No encuentro la carpeta. Puede que se haya movido o que falte conectar el disco.' : explain(e));
  } finally {
    endTask();
    for (const m of task.motors) m.close();
    await renderCopies();
    show('copias');
    focusTitle('t-copias');
  }
  return result;
}
function openedCopy(copy, extra) {
  closeCopy();
  S.copy = Object.assign({ copy, motor: new Motor(true), files: [], query: '' }, extra);
  return S.copy;
}
async function bringUpToDate(s, task) {
  const report = await s.copy.alone(() => s.copy.update(task));
  Object.assign(s, { report, checked: null, gone: new Set(report.gone), empty: !report.found && !report.failed.length });
  await rememberCopy(s.copy, s.auto);
}
function withCopy(dest, source, key, update, r) {
  return copyTask(async (task) => {
    progress.start(S.nextId, stretchTime(C.LEVELS.alto.kdf), 0);
    const copy = await FolderCopy.load(dest, key, task);
    copy.source = source;
    // Si aquí consta una más nueva, han puesto una antigua o la nube va con retraso
    const s = openedCopy(copy, { stale: r && !copy.rebuilt && r.updated > copy.updated + 2000 ? { was: copy.updated, last: r.updated } : null });
    s.auto = !!(source && r && r.watch);
    if (update) await bringUpToDate(s, task);
    if (s.auto) startWatch(s);
  });
}
function newCopy(source, parent, key, recovery, hidden) {
  return copyTask(async (task) => {
    const id = C.random(16);
    progress.start(id, stretchTime(C.LEVELS.alto.kdf), 0);
    const { locks, code } = await makeLocks(key, recovery, C.LEVELS.alto, task);
    if (code) await showCode(code);
    task.check();
    const dest = parent.name === copyName(source) ? parent : await parent.getDirectoryHandle(copyName(source), { create: true });
    const s = openedCopy(new FolderCopy({ id, name: source.name, source, hidden, locks, dest }), { code, key });
    delete draft.source;
    delete draft.dest;
    // El índice, lo primero: si esto se corta, se podrá seguir donde estaba
    await s.copy.alone(() => s.copy.saveIndex(task.motor()));
    await rememberCopy(s.copy);
    await bringUpToDate(s, task);
  });
}
/* El código se enseña antes de empezar: una copia grande tarda, y al acabar puede no haber nadie delante. */
const showCode = (code) => ask('Antes de empezar, apunta esto', [el('p', { text: 'Es el código de recuperación. Abre la copia igual que la clave, por si algún día la olvidas. Guárdalo en papel:' }),
  el('div', { class: 'codigo', text: code }), button('Copiar el código', () => copy(code, true), { class: 'b chico', icon: 'copiar' })], [{ label: 'Ya lo tengo', value: 'ok', main: true }]);

async function chooseSource(s, update) {
  const c = s.copy;
  const d = await pickFolder('origen', 'read');
  if (!d) return;
  const problem = await folderProblem(d, c.dest);
  if (problem) { toast(problem); return; }
  let some = false;
  let ours = false;
  await walk(d, (path) => { some = true; ours = ours || c.files.has(path); }, () => {});
  if (c.files.size && some && !ours) {
    const v = await ask('¿Es la misma carpeta?', [el('p', { text: 'En «' + d.name + '» no hay ninguno de los ficheros de esta copia. Si es una carpeta distinta, es mejor hacerle su propia copia: si no, se mezclarían las dos.' })], [{ label: 'Dejarlo', value: null, main: true }, { label: 'Usarla igualmente', value: 'ok' }]);
    if (v !== 'ok') return;
  }
  stopWatch(s);
  c.source = d;
  if (s.auto) startWatch(s);
  if (update) copyTask((task) => bringUpToDate(s, task)); else { await rememberCopy(c, s.auto); renderCopy(); }
}
async function updateNow(s) {
  const denied = await permission(s.copy.source, 'read', 'original');
  if (denied) toast(denied); else copyTask((task) => bringUpToDate(s, task));
}
/* Recupera en una carpeta nueva, dentro de la que se elija: así no se mezcla con lo que haya. */
async function recover(s, paths) {
  const into = await pickFolder('recuperar', 'readwrite');
  if (!into) return;
  copyTask(async (task) => {
    const name = await freeName(into, safePart(s.copy.name));
    const failed = await s.copy.all(task, await into.getDirectoryHandle(name, { create: true }), paths);
    s.checked = failed.length ? failed : null;
    toast((failed.length ? 'Recuperado lo demás en «' : 'Recuperado en «') + into.name + '/' + name + '», sin cifrar.');
  });
}
async function changeCopyKey(s) {
  const c = s.copy;
  const fields = keyFields('nueva', 'Clave nueva');
  onEnter(fields.inputs, () => $('#ventana .principal-b').click());
  const all = [...c.files.values(), ...c.old];
  const body = [el('p', { text: 'Se cambiará la cerradura de ' + plural(all.length, 'fichero', 'ficheros') + ' (' + bytes(all.reduce((a, f) => a + f.size, 0)) + '). Si la copia está en la nube, se volverán a subir. Después, la clave de ahora ya no servirá' + (c.locks.some((l) => l.recovery) ? ', ni tampoco su código de recuperación.' : '.') }),
    ...fields.nodes, el('p', { class: 'ayuda', text: '¿Crees que alguien conoce la clave de ahora? Entonces es mejor hacer una copia nueva y borrar esta: Google Drive guarda unas semanas lo que había antes, y eso se abre con la clave antigua.' })];
  const actions = [{ label: 'Cambiar la clave', value: 'ok', main: true, check: () => fields.valid() }, { label: 'Dejarla como está', value: null }];
  while (await ask('Cambiar la clave de la copia', body, actions) === 'ok') {
    if (!(await strongEnough(fields.key, fields.createPhrase))) continue;
    copyTask(async (task) => {
      progress.start(c.id, stretchTime(C.LEVELS.alto.kdf), 0);
      const { locks, code } = await makeLocks(fields.key, fields.recovery, C.LEVELS.alto, task);
      if (code) await showCode(code);
      task.check();
      await c.alone(() => c.changeLocks(task, locks));
      Object.assign(s, { key: fields.key, code, rekeyed: true, verified: false, report: null, checked: null }); // desde aquí ya se abre con la nueva
      s.checked = await c.alone(() => c.rekey(task));
    });
    return;
  }
}
/* Borrar cosas de la copia: siempre preguntando. */
async function eraseFrom(s, question, text, yes, work) {
  if (await ask(question, [el('p', { text })], [{ label: 'Dejarlo todo', value: null, main: true }, { label: yes, value: 'ok' }]) !== 'ok') return;
  try { await s.copy.alone(work); toast('Hecho.'); } catch (e) { toast(explain(e)); }
  renderCopy();
}

/* ---------- Una copia abierta ---------- */
const someNames = (paths) => listed(paths.slice(0, 3).map(baseName).concat(paths.length > 3 ? ['otros ' + nf(paths.length - 3, 0)] : []));
function renderCopy(quietly) {
  const s = S.copy;
  const c = s.copy;
  const r = s.report;
  const main = el('div', { class: 'principal resultado' });
  const add = (...kids) => main.append(...kids.filter(Boolean));
  let title = 'Copia de ' + c.name;
  let text = plural(c.files.size, 'fichero', 'ficheros') + ', ' + bytes(c.size) + '. ' + (c.updated ? 'Actualizada el ' + dateTime(c.updated) + '.' : 'Sin terminar.');
  if (r) {
    title = r.stopped ? 'Copia a medias' : r.failed.length ? 'Copia hecha, con avisos' : 'Copia al día';
    text = r.stopped ? 'Lo que ya está cifrado se queda. La próxima vez seguirá por donde iba.'
      : (r.done ? plural(r.done, 'fichero cifrado y comprobado', 'ficheros cifrados y comprobados') + ' ahora (' + bytes(r.bytes) + ').' : 'No había nada nuevo.') + (r.same ? ' ' + plural(r.same, 'ya estaba', 'ya estaban') + '.' : '')
        + (r.kept ? (r.kept === 1 ? ' Uno había cambiado, y se guarda también cómo estaba antes.' : ' ' + nf(r.kept, 0) + ' habían cambiado, y se guarda también cómo estaban antes.') : '');
  }
  if (s.rekeyed && !r) { title = 'Clave cambiada'; text = 'La copia de ' + c.name + ' ya solo se abre con la clave nueva.'; }
  add(el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: title }), el('p', { class: 'entrada', text })));
  const seal = () => receipt(c.id, null, 'La matrícula de esta copia, en dibujo. Sirve para reconocerla entre otras y no hay que guardarla.');
  const place = () => { if (quietly) $('#v-copias > .principal').replaceWith(main); else $('#v-copias').replaceChildren(main, seal()); };

  if (s.veiled) { // un rato sin tocar nada: sigue cifrando lo que llega, pero sin enseñar lo que hay
    add(watchBlock(s), block(el('p', { text: 'Llevabas un rato sin tocar nada, así que Cipher ha ocultado lo que hay en la copia. ' + (s.watch ? 'Sigue cifrando lo que llegue.' : '') }), el('div', { class: 'fila' }, button('Ver la copia', () => unveil(s), { class: 'b principal-b' }), button('Cerrar', () => { closeCopy(); renderCopies(); }, null))));
    place();
    return;
  }

  // --- lo que hay que saber
  if (s.stale) add(el('div', { class: 'aviso suave' }, el('p', null, el('strong', { text: 'La copia que había en la carpeta era antigua. ' }), (s.stale.was ? 'Era del ' + dateTime(s.stale.was) : 'Estaba sin terminar') + ', y desde aquí hiciste otra el ' + dateTime(s.stale.last) + '. Puede que la nube no hubiera terminado de sincronizar, o que alguien haya puesto una vieja. Comprueba que no falta nada.')));
  if (r && r.failed.length) add(failures('No se han podido copiar:', r.failed));
  if (r && r.lost.length) {
    const one = r.lost.length === 1;
    add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: one ? 'Falta en la copia: ' : 'Faltan en la copia: ' }), someNames(r.lost) + (one ? '. Alguien lo ha borrado de «' : '. Alguien los ha borrado de «') + c.dest.name + (one ? '», y tampoco está ya en tu carpeta.' : '», y tampoco están ya en tu carpeta.') + ' Si la copia está en Google Drive, mira en su papelera.' + (r.lost.some((p) => c.files.has(p) && !missingEnc(s, p)) ? (one ? ' Queda una versión anterior.' : ' De alguno queda una versión anterior.') : '')),
      el('div', { class: 'fila' }, button(one ? 'Quitarlo de la lista' : 'Quitarlos de la lista', () => { const out = r.lost.filter((p) => missingEnc(s, p)); r.lost = []; return s.copy.alone(() => c.remove(out)).then(() => renderCopy(), (e) => toast(explain(e))); }, { class: 'b chico' }))));
  }
  if (c.before.length) add(el('div', { class: 'aviso suave' }, el('p', null, el('strong', { text: 'El cambio de clave se quedó a medias. ' }), 'La copia ya se abre con la nueva, pero quedan ficheros con la de antes. Al actualizar se termina.'), el('div', { class: 'fila' }, button('Terminarlo ahora', () => copyTask(async (task) => { s.checked = await c.alone(() => c.rekey(task)); }), { class: 'b chico' }))));
  if (s.checked) add(s.checked.length ? failures('Estos no están bien:', s.checked) : el('p', { text: s.rekeyed && !s.verified ? 'Todos los ficheros se abren con ella.' : 'Comprobada: todos los ficheros se abren y nadie los ha tocado.' }));
  if (c.rebuilt) add(el('p', { class: 'ayuda', text: 'Faltaba el índice y Cipher lo ha rehecho a partir de los ficheros.' + (c.partial ? ' Lo que se añada desde ahora se abrirá solo con la clave que acabas de escribir.' : '') }));

  if (s.key && (r || s.rekeyed)) {
    const secret = secretBox(s.key, 'la clave');
    add(block(el('h3', { text: 'Guarda la clave' }), el('p', { text: 'Cipher no la recuerda, y sin ella la copia no se puede abrir. Mejor en papel o en otro sitio que no sea esa misma carpeta.' }), secret.box,
      el('div', { class: 'fila' }, secret.buttons, button('Imprimir hoja de recuperación', () => printCopySheet(s), { class: 'b chico', icon: 'imprimir' })),
      s.code ? el('p', { text: 'Y este es su código de recuperación. No se volverá a mostrar:' }) : null, s.code ? el('div', { class: 'codigo', text: s.code }) : null));
  }

  // --- las dos carpetas y ponerla al día
  const first = !(s.key && (r || s.rekeyed)); // lo primero que se querrá hacer, salvo que haya que guardar la clave
  add(block(el('dl', { class: 'lugares' },
    el('div', null, el('dt', { text: 'Tus ficheros, sin cifrar' }), el('dd', null, c.source ? el('b', { text: c.source.name }) : 'Falta elegir la carpeta', c.source ? button('Cambiar', () => chooseSource(s), { class: 'b texto', title: 'Si la has movido o le has cambiado el nombre' }) : null)),
    el('div', null, el('dt', { text: 'La copia, cifrada' }), el('dd', null, el('b', { text: c.dest.name })))),
  el('div', { class: 'fila' },
    c.source ? button('Actualizar la copia', () => updateNow(s), { class: first ? 'b principal-b' : 'b', icon: 'carpeta' }) : button('Elegir la carpeta original y actualizar', () => chooseSource(s, true), { icon: 'carpeta' }),
    button('Cerrar', () => { closeCopy(); renderCopies(); show('copias'); }, null))), c.source ? watchBlock(s) : null);
  add(copyList(s));

  // --- lo que ya solo está aquí
  const gone = s.gone ? [...s.gone] : [];
  if (gone.length && s.empty) { // sin ofrecer borrarlo: puede que no la haya vaciado nadie
    add(block(el('h3', { text: 'Tu carpeta está vacía' }), el('p', { text: 'La copia conserva ' + (gone.length === 1 ? 'el fichero' : 'los ' + nf(gone.length, 0) + ' ficheros') + ' que había. Si no la has vaciado tú, comprueba que el disco está conectado.' }), button(gone.length === 1 ? 'Recuperarlo' : 'Recuperarlos', () => recover(s, gone), { class: 'b chico', icon: 'guardar' })));
  } else if (gone.length) {
    const one = gone.length === 1;
    add(block(el('h3', { text: one ? 'Un fichero ya solo está en la copia' : nf(gone.length, 0) + ' ficheros ya solo están en la copia' }), el('p', { text: (one ? 'Lo has quitado de tu carpeta, y la copia lo conserva: ' : 'Los has quitado de tu carpeta, y la copia los conserva: ') + someNames(gone) + '.' }),
      el('div', { class: 'fila' }, button(one ? 'Recuperarlo' : 'Recuperarlos', () => recover(s, gone), { class: 'b chico', icon: 'guardar' }),
        button(one ? 'Quitarlo también de la copia' : 'Quitarlos también de la copia', () => eraseFrom(s, one ? '¿Quitarlo de la copia?' : '¿Quitarlos de la copia?', 'Se borrará de la copia todo lo que hay de ' + someNames(gone) + '. Si no ' + (one ? 'lo' : 'los') + ' tienes en otro sitio, ' + (one ? 'lo' : 'los') + ' perderás.', one ? 'Borrarlo' : 'Borrarlos', () => { s.gone = new Set(); return c.remove(gone); }), { class: 'b chico' }))));
  }
  if (c.old.length) {
    const old = c.old.filter((f) => f.until < Date.now() - 90 * 24 * HOUR);
    const size = (list) => bytes(list.reduce((a, f) => a + f.size, 0));
    const erase = (list, limit) => eraseFrom(s, '¿Borrar versiones anteriores?', 'Se borrará cómo estaban antes ' + plural(new Set(list.map((f) => f.path)).size, 'fichero', 'ficheros') + ' (' + size(list) + '). La última versión de cada uno se queda.', 'Borrarlas', () => c.prune(limit));
    add(block(el('h3', { text: 'Versiones anteriores' }), el('p', { text: 'Cuando un fichero cambia, la copia guarda también cómo estaba antes. ' + (c.old.length === 1 ? 'Ahora hay una, que ocupa ' + size(c.old) + '. Para verla' : 'Ahora hay ' + nf(c.old.length, 0) + ', que ocupan ' + size(c.old) + '. Para verlas') + ', pulsa el reloj del fichero en la lista.' }),
      el('div', { class: 'fila' }, old.length && old.length < c.old.length ? button('Borrar las de hace más de tres meses', () => erase(old, Date.now() - 90 * 24 * HOUR), { class: 'b chico' }) : null, button(c.old.length === 1 ? 'Borrarla' : 'Borrarlas todas', () => erase(c.old, Infinity), { class: 'b chico' }))));
  }
  if (c.files.size) {
    add(block(el('h3', { text: 'Con la copia entera' }), el('div', { class: 'fila' }, button('Recuperarlo todo', () => recover(s), { class: 'b chico', icon: 'guardar' }),
      button('Comprobar que todo se abre', () => copyTask(async (task) => { s.report = null; s.checked = await c.alone(() => c.all(task, null)); s.verified = true; }), { class: 'b chico', icon: 'bien' }),
      button('Cambiar la clave', () => changeCopyKey(s), { class: 'b chico', icon: 'llave' }))));
  }
  place();
}
const missingEnc = (s, path) => { const f = s.copy.files.get(path); return !!f && !s.copy.there.has(f.file); };

/* Lista con buscador. En una copia abierta deja ver y guardar; desde el índice suelto dice qué .enc hay que bajar. */
function copyList(s) {
  const versions = new Map();
  for (const f of s.copy.old) versions.set(f.path, (versions.get(f.path) || 0) + 1);
  const all = [...s.copy.files].map(([name, f]) => ({ name, size: f.size, mtime: f.mtime, enc: f.file })).sort((a, b) => byName.compare(a.name, b.name));
  const list = el('ul', { class: 'lista' });
  const search = el('input', { type: 'text', id: 'busca', placeholder: 'Buscar por nombre o carpeta', 'aria-label': 'Buscar en la copia', autocomplete: 'off', spellcheck: 'false' });
  const row = (f, i) => {
    const cut = f.name.lastIndexOf('/');
    const name = baseName(f.name).replace(HIDDEN, '');
    const n = versions.get(f.name);
    return el('li', null, el('span', null, icon('fichero')), el('div', { class: 'nombre' }, el('span', { text: name, title: f.name }), el('small', { text: s.loose ? baseName(f.enc) : (cut > 0 ? f.name.slice(0, cut) : dateTime(f.mtime)) + (s.gone && s.gone.has(f.name) ? '. Ya solo está en la copia' : '') })), el('span', { class: 'cuanto', text: bytes(f.size) }),
      n ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Versiones anteriores de ' + name, title: plural(n, 'versión anterior', 'versiones anteriores'), onclick: () => showVersions(f.name, s) }, icon('reloj')) : null, fileButtons(f, name, s, () => preview(i, s)));
  };
  const fill = () => {
    s.query = search.value;
    const words = strip(search.value).split(/\s+/).filter(Boolean);
    s.files = words.length ? all.filter((f) => { const t = strip(f.name); return words.every((w) => t.includes(w)); }) : all;
    list.replaceChildren(...s.files.slice(0, 100).map(row), ...(s.files.length > 100 ? [el('li', { class: 'ayuda', text: 'y ' + nf(s.files.length - 100, 0) + ' más. Busca para encontrarlos.' })] : !s.files.length ? [el('li', { class: 'ayuda', text: all.length ? 'Nada con ese nombre.' : 'Todavía no hay nada.' })] : []));
  };
  search.value = s.query;
  search.oninput = fill;
  fill();
  return block(el('h3', { text: 'Lo que hay en la copia' }), all.length > 8 ? el('div', { class: 'todo' }, search) : null, list);
}
function fileButtons(f, name, s, see) {
  if (s.loose) return el('button', { type: 'button', class: 'redondo', 'aria-label': 'Copiar el nombre que tiene ' + name + ' en la copia', title: 'Copiar su nombre en la copia', onclick: () => copy(baseName(f.enc)) }, icon('copiar'));
  return [previewKind(f.name, f.size) ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Ver ' + name, title: 'Ver sin guardar', onclick: see }, icon('ver')) : null,
    el('button', { type: 'button', class: 'redondo', 'aria-label': 'Guardar ' + name, title: 'Guardar', onclick: () => { for (const d of $$('#ventana[open]')) d.close(); saveOne(f, s); } }, icon('guardar'))];
}
function showVersions(path, s) {
  const list = s.copy.old.filter((f) => f.path === path).sort((a, b) => b.mtime - a.mtime || b.until - a.until).map((f) => ({ name: path, as: baseName(dated(path, f.mtime)), size: f.size, mtime: f.mtime, enc: f.file }));
  ask('Versiones anteriores', [el('p', { text: '«' + baseName(path) + '» ha cambiado desde que está en la copia. Así estaba antes:' }),
    el('ul', { class: 'lista' }, list.map((f, i) => { const when = 'Del ' + dateTime(f.mtime); return el('li', null, el('div', { class: 'nombre' }, el('span', { text: when }), s.loose ? el('small', { text: baseName(f.enc) }) : null), el('span', { class: 'cuanto', text: bytes(f.size) }), fileButtons(f, 'la versión del ' + dateTime(f.mtime), s, () => preview(i, s, list))); }))],
  [{ label: 'Hecho', value: null, main: true }]);
}

function printCopySheet(s) {
  S.result = { outputs: [{ id: s.copy.id, name: s.copy.dest.name }], folder: true, key: s.key, phrase: !!asWords(s.key), code: s.code, when: s.rekeyed ? Date.now() : s.copy.updated || Date.now() };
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
  $('#v-resultado').replaceChildren(main, receipt(s.copy.id, null, 'La matrícula de esta copia, en dibujo.'));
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
      const p = await s.motor.call('open', { source: file, creds: { masters: s.index.copy.masters } });
      await s.motor.call('verify', { sid: p.sid });
      packages.push(Object.assign(p, { item, notes: [], key: '', verified: true }));
    } catch (e) { failed.push({ item, error: e.code === 'BAD_KEY' ? new C.CipherError('NOT_THIS_COPY') : e }); }
  }
  if (!packages.length) { toast(failed[0].error.message); return; }
  s.packages = packages;
  s.failed = failed;
  renderOpened();
}
