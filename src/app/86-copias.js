/* ---------- La pantalla «Copias» ----------
 * S.copy, mientras hay una abierta: { copy, motor, files, look, explorer, thumbs, report, gone, checked, matched, key, code, stale, auto, watch,
 * veiled }. `auto` es que se quiere vigilar la carpeta; `watch`, que se está vigilando. */
const canCopy = !!window.showDirectoryPicker && !/Android/.test(navigator.userAgent); // en Android una escritura cortada puede dejar el fichero a medias
const draft = {}; // lo elegido para una copia nueva: { source, dest, name }
function closeCopy() {
  const s = S.copy;
  if (!s) return;
  S.copy = null;
  backButton();
  stopWatch(s);
  dropThumbs(s);
  const end = () => { s.copy.wipe(); s.motor.close(); };
  if (s.copy.turn) s.copy.turn.then(end); else end(); // si estaba escribiendo, que antes deje el índice bien
}
const NO_FOLDER = isMobile ? 'No encuentro la copia en esa carpeta. Comprueba que tienes conexión, o vuelve a elegirla.' : 'No encuentro la carpeta. Puede que se haya movido o que falte conectar el disco.';
const pickFolder = (id, mode) => showDirectoryPicker({ id, mode }).catch((e) => { if (e.name !== 'AbortError') toast(explain(e)); return null; });

/* La carpeta de una copia: la elegida, o la única copia que haya dentro. */
async function findCopy(dir) {
  if (await hasFile(dir, INDEX) || /^Copia de /.test(dir.name)) return dir;
  const inside = [];
  let some = false; // sin índice, pero con ficheros cifrados: se puede rehacer
  for await (const h of dir.values()) if (h.kind !== 'directory') some = some || /\.enc$/i.test(h.name); else if (await hasFile(h, INDEX)) inside.push(h);
  if (some) return dir;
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
const draftName = () => (draft.name ? safePart(draft.name) : copyName(draft.source)); // la carpeta de la copia nueva
const copyHow = (c) => ({ kdf: (c.locks.find((l) => !l.recovery) || c.locks[0]).kdf });

async function renderCopies() {
  const box = $('#v-copias');
  if (S.copy) { if (S.copy.loose) renderLoose(S.copy); else renderCopy(); return; }
  if (!canCopy) { await renderReading(); return; }
  const main = el('div', { class: 'principal resultado' });
  const aside = el('aside', { class: 'comprobante solo-ancho' }, Seal.of(S.nextId, 0), el('h3', { text: 'De la copia no se pierde nada' }), el('p', { class: 'ayuda', text: 'Si borras un fichero de tu carpeta, la copia lo conserva. Y si lo cambias, o metes otro con el mismo nombre, guarda también el de antes.' }), howBlock('Con qué se cifra', { kdf: C.LEVELS.alto.kdf }));
  main.append(el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: 'Copia cifrada de una carpeta' }),
    el('p', { class: 'entrada', text: 'Tú sigues usando tu carpeta de siempre, sin cifrar. Cipher deja en otra una copia cifrada, por ejemplo en la que sincroniza Google Drive. La primera vez lo cifra todo; después, solo lo nuevo y lo que haya cambiado.' })));
  const known = await rememberedCopies();
  if (S.copy) return; // se ha abierto una mientras se leía
  if (known.length) {
    main.append(block(el('h3', { text: 'Tus copias' }), el('ul', { class: 'lista' }, known.map((r) => el('li', null, Seal.of(C.unhex(r.id), 1, 'mini'),
      el('div', { class: 'nombre' }, el('span', { text: r.name }), el('small', { text: 'En «' + r.dest.name + '». ' + (r.updated ? 'Actualizada el ' + dateTime(r.updated) + (r.issues ? ', con avisos. Ábrela para verlos.' : '.') : 'Sin terminar.') })),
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
    names.dest.replaceChildren(...(draft.dest ? [el('b', { text: draft.dest.name }), draft.source ? el('span', { class: 'ayuda', text: ' Dentro se creará «' + draftName() + '», cifrada.' }) : ''] : [el('span', { class: 'ayuda', text: 'Por ejemplo, «Mi unidad» de Google Drive.' })]));
    alias.placeholder = draft.source ? copyName(draft.source) : 'Copia de…';
    problem.textContent = draft.source && draft.dest ? await newProblem(draft.source, draft.dest) : '';
  };
  const alias = el('input', { type: 'text', id: 'nombre-copia', autocomplete: 'off', spellcheck: 'false', maxlength: '80', value: draft.name || '' });
  alias.onchange = () => { draft.name = alias.value.trim(); chosen(); };
  const choose = (what, id, mode) => async () => { const d = await pickFolder(id, mode); if (d) { draft[what] = d; chosen(); } };
  const fields = keyFields('clave-copia', 'Clave');
  const hidden = el('input', { type: 'checkbox', role: 'switch', checked: true });
  const start = async () => {
    draft.name = alias.value.trim();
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
    el('div', null, el('label', { for: 'nombre-copia', text: 'Nombre de la carpeta cifrada, si quieres otro' }), alias,
      el('p', { class: 'ayuda', text: 'Este nombre se ve siempre, también en la nube. Si el de tu carpeta dice demasiado, como «Informes médicos», pon uno que no diga nada.' })),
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
  const name = draft.name ? safePart(draft.name) : copyName(source);
  const own = dest.name === name;
  if (!own && await hasFile(dest, INDEX)) return '«' + dest.name + '» es la copia de otra carpeta. Elige la carpeta en la que está, no la copia.';
  let there = own ? dest : null;
  if (!own) try { there = await dest.getDirectoryHandle(name); } catch (e) { /* no hay ninguna */ }
  if (there && (await new FolderCopy({ dest: there }).names()).size) return 'Ahí ya hay una «' + there.name + '». Si es la de esta carpeta, ábrela más abajo, en «Abrir una copia», y actualízala. Si es la de otra que se llama igual, elige otro sitio. Y si ya no la quieres, bórrala antes.';
  return '';
}

/* ---------- Lo que hace cada botón ---------- */
async function askCopyKey(name, label, prepare, wrong) {
  const key = el('input', { type: 'password', id: 'pide-copia', autofocus: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const eye = button('Ver', () => { key.type = key.type === 'password' ? 'text' : 'password'; eye.lastChild.textContent = key.type === 'text' ? 'Ocultar' : 'Ver'; key.focus(); }, { class: 'b texto' });
  const note = el('p', { class: 'ayuda ojo', role: 'alert', text: wrong || '' });
  onEnter([key], () => $('#ventana .principal-b').click());
  const v = await ask(name ? 'Copia de ' + name : 'La clave de la copia', [el('div', null, el('label', { for: 'pide-copia', text: 'Su clave' }), el('div', { class: 'campo' }, key, eye)), note], [{ label, value: 'ok', main: true, check: async () => {
    if (!key.value) { note.textContent = 'Falta la clave.'; key.focus(); return false; }
    const error = prepare ? await prepare() : '';
    note.textContent = error;
    return !error;
  } }, { label: 'Cancelar', value: null }]);
  return v === 'ok' ? key.value : '';
}
/* Pide la clave las veces que haga falta. `run` devuelve 'BAD_KEY' si no era esa. `note`, lo que haya que decir ya la primera vez. */
async function withKey(name, label, prepare, run, note) {
  for (let wrong = note; ; wrong = 'Esa no es la clave de esta copia. Revisa mayúsculas, espacios y el idioma del teclado.') {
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
    else if (e.code !== 'ABORTED') toast(e.name === 'NotFoundError' ? NO_FOLDER : explain(e));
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
  S.copy = Object.assign({ copy, motor: new Motor(true), files: [] }, extra);
  return S.copy;
}
async function bringUpToDate(s, task) {
  const report = await s.copy.alone(() => s.copy.update(task));
  Object.assign(s, { report, checked: null, matched: null, gone: new Set(report.gone), empty: !report.found && !report.failed.length });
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
    copy.held = !!(s.stale || copy.rebuilt); // puede que la nube esté a medias: no se escribe nada sin preguntar
    if (update && !copy.held) await bringUpToDate(s, task);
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
    const name = draft.name ? safePart(draft.name) : copyName(source);
    const dest = parent.name === name ? parent : await parent.getDirectoryHandle(name, { create: true });
    const s = openedCopy(new FolderCopy({ id, name: source.name, source, hidden, locks, dest }), { code, key });
    for (const k of Object.keys(draft)) delete draft[k];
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
  if (denied) toast(denied); else await copyTask((task) => bringUpToDate(s, task));
}
/* La copia estaba atrasada, o sin su índice, y Cipher no escribía en ella. Se sigue con lo que hay. */
async function release(s) {
  const c = s.copy;
  const { why } = c;
  Object.assign(c, { held: false, why: null });
  s.stale = null;
  if (why) { await copyTask((task) => c.refresh(task.motor(), true)); if (S.copy !== s || c.held) return; } // con la de la carpeta, aunque sea más antigua
  if (!c.source) { renderCopy(); return; }
  await updateNow(s);
  if (S.copy === s && s.auto) { startWatch(s); repaintCopy(); }
}
/* ¿Ha terminado ya la nube de traer la buena? */
function lookAgain(s) {
  const c = s.copy;
  return copyTask(async (task) => {
    try { await c.refresh(task.motor()); } catch (e) { if (e.code !== 'HELD') throw e; toast(c.why.what === 'falta' ? 'Sigue faltando el índice.' : 'Sigue siendo la antigua.'); return; }
    c.there = await c.names();
    if (s.stale && c.updated + 2000 < s.stale.last) { toast('Sigue siendo la antigua.'); return; }
    s.stale = null;
    Object.assign(c, { held: false, why: null });
    if (s.auto) startWatch(s);
    toast('Ya está la última.');
  });
}
async function matchNow(s) {
  const denied = await permission(s.copy.source, 'read', 'original');
  if (denied) { toast(denied); return; }
  copyTask(async (task) => { s.report = s.checked = null; s.matched = await s.copy.alone(() => s.copy.match(task), true); });
}
/* Lo recuperado sale sin cifrar: no puede acabar en una copia cifrada, que suele estar en la nube. */
async function goodToRecover(into, s) {
  try {
    for (const dest of [s.copy.dest, ...(await rememberedCopies()).map((r) => r.dest)]) {
      if (await dest.resolve(into)) { await ask('Ahí no', [el('p', { text: '«' + dest.name + '» es una copia cifrada, y lo que recuperes sale sin cifrar. Si la carpeta se sube a la nube, se subiría a la vista de cualquiera que entre en tu cuenta. Elige otra, por ejemplo una de Descargas.' })], [{ label: 'Entendido', value: null, main: true }]); return false; }
    }
    if (await into.resolve(s.copy.dest)) {
      return await ask('¿Se sube esa carpeta a la nube?', [el('p', { text: 'Dentro de «' + into.name + '» está la copia cifrada. Si es una carpeta de Google Drive o parecida, lo que recuperes se subirá también, sin cifrar.' })], [{ label: 'Elegir otra', value: null, main: true }, { label: 'No se sube, seguir', value: 'ok' }]) === 'ok';
    }
    const { source } = s.copy;
    if (source && await source.resolve(into)) {
      return await ask('Esa carpeta es de las que se copian', [el('p', { text: '«' + into.name + '» está dentro de «' + source.name + '». Lo que recuperes ahí se volverá a copiar, como si fuera nuevo.' })], [{ label: 'Elegir otra', value: null, main: true }, { label: 'Dejarlo ahí', value: 'ok' }]) === 'ok';
    }
  } catch (e) { /* si no se puede mirar, se deja a quien la ha elegido */ }
  return true;
}
/* Recupera ficheros, que salen sin cifrar. Los que ya no están en la carpeta original pueden volver a su sitio. */
async function recover(s, paths) {
  const { source } = s.copy;
  const want = paths || [...s.copy.files.keys()];
  const where = source ? await askWhere(source, want) : 'otra';
  if (where === 'sitio') { putBack(s, want); return; }
  const into = where && await pickFolder('recuperar', 'readwrite');
  if (!into) return;
  if (source && await source.isSameEntry(into).catch(() => false)) putBack(s, want);
  else if (await goodToRecover(into, s)) recoverInto(s, into, want);
}
async function askWhere(source, want) {
  const one = want.length === 1;
  const home = '«' + source.name + '»';
  const cancel = { label: 'Cancelar', value: null };
  const title = one ? '¿Dónde lo dejo?' : '¿Dónde los dejo?';
  if (want.length > 500) toast('Un momento: mirando cuáles faltan en tu carpeta.');
  let missing = null; // si no se puede mirar, porque aún no hay permiso o falta el disco, no se sabe
  try { if (!source.queryPermission || await source.queryPermission({ mode: 'read' }) === 'granted') missing = (await absent(source, want)).length; } catch (e) { /* no se sabe */ }
  if (missing === 0) { // todos siguen en su sitio
    if (navigator.userActivation.isActive) return 'otra';
    return ask(title, [el('p', { text: 'En ' + home + ' no falta ninguno. Elige otra carpeta para sacarlos también ahí.' })], [{ label: 'Elegir la carpeta', value: 'otra', main: true }, cancel]); // se ha tardado en mirarlo, y el navegador pide otra pulsación
  }
  const all = missing === want.length;
  const now = missing === null ? '' : all ? (one ? 'Ya no está en ' : 'Ya no están en ') + home + '. ' : 'En ' + home + (missing === 1 ? ' falta uno' : ' faltan ' + nf(missing, 0)) + ' de los ' + nf(want.length, 0) + '. ';
  return ask(title, [el('p', { text: now + (one ? 'Puede volver a donde estaba' : 'Pueden volver a donde estaban') + ', o ir a una carpeta nueva dentro de la que elijas.' }),
    all ? null : el('p', { text: one ? 'Si todavía está en su sitio, no se toca.' : 'Los que todavía están en su sitio no se tocan.' }), el('p', { class: 'ayuda', text: one ? 'Sale sin cifrar.' : 'Salen sin cifrar.' })].filter(Boolean),
  [{ label: 'En su sitio', value: 'sitio', main: true }, { label: 'En otra carpeta', value: 'otra' }, cancel]);
}
/* En su sitio de la carpeta original. Solo los que faltan: lo que haya no se toca. */
async function putBack(s, want) {
  const { source } = s.copy;
  const denied = await permission(source, 'readwrite', 'original');
  if (denied) { toast(denied); return; }
  copyTask(async (task) => {
    if (s.look) s.look.picked = null;
    task.show.phase('Mirando cuáles faltan');
    const paths = await absent(source, want);
    const failed = await s.copy.all(task, source, paths);
    const bad = new Set(failed.map((f) => f.path));
    if (s.gone) for (const p of paths) if (!bad.has(p)) s.gone.delete(p);
    s.checked = failed.length ? failed : null;
    const n = paths.length - failed.length;
    toast(!paths.length ? 'No faltaba ninguno en «' + source.name + '».' : (n === 1 ? 'Un fichero ha vuelto' : nf(n, 0) + ' ficheros han vuelto') + ' a su sitio, en «' + source.name + '».' + (failed.length ? ' Los demás no se han podido recuperar.' : paths.length < want.length ? ' Los demás ya estaban.' : ''));
  });
}
/* En una carpeta nueva dentro de otra, para que no se mezcle con lo que haya. */
function recoverInto(s, into, paths) {
  copyTask(async (task) => {
    if (s.look) s.look.picked = null;
    const name = await freeName(into, safePart(s.copy.name));
    const failed = await s.copy.all(task, await into.getDirectoryHandle(name, { create: true }), paths);
    s.checked = failed.length ? failed : null;
    toast((failed.length ? 'Recuperado lo demás en «' : 'Recuperado en «') + into.name + '/' + name + '», sin cifrar.');
  });
}
async function changeCopyKey(s) {
  const c = s.copy;
  if (isHeld(c)) return;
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
/* Eliminar ficheros. Si siguen en la carpeta original hay que borrarlos también de ella: si no, volverían a copiarse.
 * Devuelve si se ha eliminado algo. */
async function removeFiles(s, paths) {
  const c = s.copy;
  if (isHeld(c)) return false;
  let source = c.source;
  const was = new Map(paths.map((path) => [path, c.files.get(path).file])); // su .enc, y abajo cómo está su original: lo que se va a enseñar
  const seen = new Map();
  const still = [];
  const changed = [];
  try {
    if (source) {
      const denied = await permission(source, 'read', 'original');
      if (denied) { toast(denied); return false; }
      const original = new Exact(source);
      for (const path of paths) {
        const h = await original.get(path);
        if (!h || h.kind !== 'file') continue;
        const f = c.files.get(path);
        const file = await h.getFile().catch((e) => { if (e.name === 'NotFoundError') return null; throw e; }); // acaba de desaparecer
        if (!file) continue;
        still.push(path);
        seen.set(path, stampOf(file));
        if (file.size !== f.size || ![f.mtime, f.seen].includes(file.lastModified)) changed.push(path);
      }
    }
  } catch (e) {
    if (e.name !== 'NotFoundError') { toast(explain(e)); return false; }
    source = null; // no está la carpeta: se elimina de la copia y se avisa
  }
  const one = paths.length === 1;
  const lo = one ? 'lo' : 'los';
  const borrar = one ? 'Se borrará' : 'Se borrarán';
  const what = one ? '«' + baseName(paths[0]) + '»' : nf(paths.length, 0) + ' ficheros: ' + someNames(paths);
  const versions = c.old.filter((f) => paths.includes(f.path)).length;
  const body = [el('p', { text: what + '.' }),
    el('p', { text: still.length ? borrar + ' de la copia y también de tu carpeta «' + c.source.name + '», sin pasar por la papelera.' + (still.length < paths.length ? ' En tu carpeta ' + (still.length === 1 ? 'queda uno' : 'quedan ' + nf(still.length, 0)) + '; los demás ya solo están en la copia.' : '')
      : source ? 'En tu carpeta ya no ' + (one ? 'está' : 'están') + ': si no ' + lo + ' tienes en otro sitio, ' + lo + ' perderás.' : (c.source ? 'No encuentro tu carpeta «' + c.source.name + '», así que no sé si ' + (one ? 'sigue' : 'siguen') + ' en ella. ' : '') + borrar + ' de la copia. ' + (one ? 'Si sigue en tu carpeta original, volverá' : 'Los que sigan en tu carpeta original volverán') + ' cuando la actualices.' }),
    changed.length ? el('p', { class: 'ojo', text: (one ? 'Lo has cambiado' : 'Has cambiado ' + someNames(changed)) + ' desde la última copia, y esos cambios no están en ningún otro sitio.' }) : '',
    versions ? el('p', { text: versions === 1 ? 'Se borrará también su versión anterior.' : 'Se borrarán también sus ' + nf(versions, 0) + ' versiones anteriores.' }) : '',
    still.length ? el('p', { class: 'ayuda', text: '¿Quieres conservar ' + (one ? 'el original' : 'los originales') + '? Sáca' + lo + ' antes de «' + c.source.name + '». Si ' + (one ? 'se queda' : 'se quedan') + ' ahí, Cipher ' + lo + ' volvería a copiar.' }) : ''];
  if (await ask(one ? '¿Eliminarlo?' : '¿Eliminarlos?', body, [{ label: one ? 'Dejarlo' : 'Dejarlos', value: null, main: true }, { label: still.length ? 'Eliminar' + lo + ' de los dos sitios' : 'Eliminar' + lo, value: 'ok' }]) !== 'ok') return false;
  if (still.length) {
    const denied = await permission(c.source, 'readwrite', 'original');
    if (denied) { toast(denied); return false; }
  }
  let failed = null;
  let done = false;
  let other = 0; // lo que ha cambiado mientras se preguntaba
  let unlike = 0; // lo que no es igual en los dos sitios, aunque su tamaño y su fecha digan que sí
  const erase = () => c.alone(async () => {
    const motor = new Motor(true);
    try { await sweep(motor); } finally { motor.close(); }
  });
  const sweep = async (motor) => {
    await c.refresh(motor); // si desde otra pestaña han cambiado la clave, no se toca nada
    const out = new Set(paths.filter((p) => c.files.has(p)));
    const original = source && new Exact(source);
    for (const path of [...out]) {
      // Solo se borra lo que se ha enseñado. Si otro programa acaba de guardar algo nuevo, no se toca
      let now = '';
      let file = null;
      try { const h = original && await original.get(path); if (h && h.kind === 'file') { file = await h.getFile(); now = stampOf(file); } } catch (e) { if (e.name !== 'NotFoundError') { out.delete(path); failed = e; continue; } }
      if (now !== (seen.get(path) || '') || c.files.get(path).file !== was.get(path)) { out.delete(path); other++; continue; }
      // Y solo si en la copia está lo mismo, o si se ha avisado de que no. Hay programas que cambian un fichero y le dejan la fecha
      if (file && !changed.includes(path)) {
        const same = await sameInCopy(c, motor, path, file).catch((e) => { failed = e; return null; });
        if (!same) { out.delete(path); if (same === false) { c.differ.add(path); unlike++; } continue; }
      }
      // Primero el original: si no se deja borrar, la copia se queda como está
      if (now) try { await eraseAt(source, path); } catch (e) { out.delete(path); failed = e; }
    }
    if (out.size) await c.remove([...out]);
    done = out.size > 0;
    if (s.gone) for (const path of out) s.gone.delete(path);
    if (s.look) s.look.picked = null;
    toast(failed ? 'No se ha podido eliminar todo. ' + explain(failed) : other ? (other === 1 ? 'Un fichero ha cambiado mientras preguntaba, y no se ha eliminado.' : nf(other, 0) + ' ficheros han cambiado mientras preguntaba, y no se han eliminado.') + ' Míralo y vuelve a intentarlo.'
      : unlike ? (unlike === 1 ? 'Un fichero no es igual en tu carpeta y en la copia, y no se ha eliminado.' : nf(unlike, 0) + ' ficheros no son iguales en tu carpeta y en la copia, y no se han eliminado.') + ' Actualiza la copia y vuelve a intentarlo.' : 'Eliminado. Si la copia está en la nube, puede quedar un tiempo en su papelera, cifrado.');
  };
  if (paths.length > 100 || still.reduce((a, p) => a + c.files.get(p).size, 0) > 5e7) await copyTask((task) => { task.show.phase('Eliminando', plural(paths.length, 'fichero', 'ficheros')); return erase(); });
  else try { await erase(); } catch (e) { toast(explain(e)); }
  if (S.copy === s && current === 'copias') { s.report = null; repaintCopy(); }
  return done;
}
/* ¿Es el original lo mismo que hay en la copia? Si lo de la copia no se puede abrir, no hay con qué comparar, y manda lo que se ha pedido. */
async function sameInCopy(c, motor, path, file) {
  let p;
  try { p = await c.open(motor, path, c.files.get(path)); } catch (e) { if (BROKEN.includes(e.code) || e.name === 'NotFoundError') return true; throw e; }
  try { return await c.sameContent(motor, p.sid, { file, size: file.size }); } finally { await motor.call('close', { sid: p.sid }); }
}
const isHeld = (c) => { if (c.held) toast(explain(new C.CipherError('HELD'))); return c.held; };
/* Borrar cosas de la copia: siempre preguntando. */
async function eraseFrom(s, question, text, yes, work) {
  if (isHeld(s.copy)) return;
  if (await ask(question, [el('p', { text })], [{ label: 'Dejarlo todo', value: null, main: true }, { label: yes, value: 'ok' }]) !== 'ok') return;
  try { await s.copy.alone(work); toast('Hecho.'); } catch (e) { toast(explain(e)); }
  renderCopy();
}

/* ---------- Una copia abierta ---------- */
const someNames = (paths, total = paths.length) => listed(paths.slice(0, 3).map(baseName).concat(total > 3 ? [total === 4 ? 'otro más' : 'otros ' + nf(total - 3, 0)] : []));
function renderCopy(quietly) {
  const s = S.copy;
  const c = s.copy;
  const r = c.held ? null : s.report; // lo que dijera ya no vale
  const main = el('div', { class: 'principal resultado' });
  const rest = el('div', { class: 'principal resultado' }); // lo que va debajo de la lista
  let part = main;
  const add = (...kids) => part.append(...kids.filter(Boolean));
  const missing = c.held ? [] : c.missing;
  let title = 'Copia de ' + c.name;
  let text = plural(c.files.size, 'fichero', 'ficheros') + ', ' + bytes(c.size) + '. ' + (c.updated ? 'Actualizada el ' + dateTime(c.updated) + '.' : 'Sin terminar.');
  if (r) {
    title = r.stopped ? 'Copia a medias' : missing.length ? (missing.length === 1 ? 'Falta un fichero en la copia' : 'Faltan ' + nf(missing.length, 0) + ' ficheros en la copia') : r.failed.length || r.lost.length || c.lapsed.size ? 'Copia hecha, con avisos' : 'Copia al día';
    text = r.stopped ? 'Lo que ya está cifrado se queda. La próxima vez seguirá por donde iba.'
      : (r.done ? plural(r.done, 'fichero cifrado y comprobado', 'ficheros cifrados y comprobados') + ' ahora (' + bytes(r.bytes) + ').' : r.moved ? '' : 'No había nada nuevo.')
        + (r.moved ? (r.done ? ' ' : '') + plural(r.moved, 'fichero ha', 'ficheros han') + ' cambiado de sitio o de nombre, y en la copia también, sin volver a cifrar' + (r.moved === 1 ? 'lo.' : 'los.') : '') + (r.same ? ' ' + plural(r.same, 'ya estaba', 'ya estaban') + '.' : '')
        + (r.kept ? (r.kept === 1 ? ' Uno había cambiado, y se guarda también cómo estaba antes.' : ' ' + nf(r.kept, 0) + ' habían cambiado, y se guarda también cómo estaban antes.') : '');
  }
  if (s.rekeyed && !r) { title = 'Clave cambiada'; text = 'La copia de ' + c.name + ' ya solo se abre con la clave nueva.'; }
  add(el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: title }), el('p', { class: 'entrada', text })));
  const seal = () => receipt(c.id, null, 'La matrícula de esta copia, en dibujo. Sirve para reconocerla entre otras y no hay que guardarla.', copyHow(c));
  const place = () => {
    const parts = $$('#v-copias > .principal');
    if (quietly && !s.veiled && s.explorer && s.explorer.node.isConnected && parts.length === 2) { // lo de en medio no se mueve
      parts[0].replaceWith(main);
      parts[1].replaceWith(rest);
      s.explorer.refresh();
      return;
    }
    s.explorer = s.veiled ? null : explorer(s);
    $('#v-copias').replaceChildren(main, seal(), ...(s.veiled ? [] : [s.explorer.node, rest]));
    if (s.explorer) s.explorer.restore();
  };

  if (s.veiled) { // un rato sin tocar nada: sigue cifrando lo que llega, pero sin enseñar lo que hay
    add(watchBlock(s), block(el('p', { text: 'Llevabas un rato sin tocar nada, así que Cipher ha ocultado lo que hay en la copia. ' + (s.watch ? 'Sigue cifrando lo que llegue.' : '') }), el('div', { class: 'fila' }, button('Ver la copia', () => unveil(s), { class: 'b principal-b' }), button('Cerrar', () => { closeCopy(); renderCopies(); }, null))));
    place();
    return;
  }

  // --- lo que hay que saber
  if (s.stale) add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: 'La copia que hay en la carpeta es antigua. ' }), (s.stale.was ? 'Es del ' + dateTime(s.stale.was) : 'Está sin terminar') + ', y desde aquí hiciste otra el ' + dateTime(s.stale.last) + '. Lo más probable es que la nube no haya terminado de sincronizar. Puedes ver lo que hay, pero Cipher no cambiará nada en ella hasta que decidas.'),
    el('div', { class: 'fila' }, button('Volver a mirar', () => lookAgain(s), { class: 'b chico' }), button('Seguir con esta', () => release(s), { class: 'b chico' }))));
  if (c.held && c.why) {
    const gone = c.why.what === 'falta';
    add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: gone ? 'El índice ha desaparecido de la carpeta de la copia. ' : 'La copia de la carpeta ha vuelto atrás. ' }),
      (gone ? 'Estaba hace un momento.' : 'Ahora ' + (c.why.was ? 'es del ' + dateTime(c.why.was) : 'está sin terminar') + ', y la que tienes abierta, del ' + dateTime(c.why.last) + '.') + ' Lo más probable es que la nube esté sincronizando. Cipher no cambiará nada en ella hasta que decidas.'),
    el('div', { class: 'fila' }, button('Volver a mirar', () => lookAgain(s), { class: 'b chico' }), button(gone ? 'Escribirlo otra vez' : 'Seguir con la de la carpeta', () => release(s), { class: 'b chico' }))));
  }
  if (c.rebuilt) {
    const how = c.rebuilt === 'anterior' ? 'Cipher ha rehecho la lista con los ficheros y con el índice de la vez anterior' + (c.updated ? ', del ' + dateTime(c.updated) : '') + '. Lo que hayas movido después sale donde estaba, y al actualizar vuelve a su sitio.' : 'Cipher ha rehecho la lista a partir de los ficheros. Los que habías movido o cambiado de nombre salen como estaban al cifrarlos.';
    add(el('div', { class: c.held ? 'aviso' : 'aviso suave' }, el('p', null, el('strong', { text: 'Falta el índice de la copia, o está dañado. ' }), how + (c.partial ? ' Lo que se añada desde ahora se abrirá solo con la clave que acabas de escribir.' : '') + (c.held ? ' Si la nube todavía está sincronizando, cierra la copia y ábrela cuando acabe. Si no, mira que no falte nada y sigue.' : '')),
      c.held ? el('div', { class: 'fila' }, button('Seguir con esta lista', () => release(s), { class: 'b chico' })) : null));
  }
  if (!r && missing.length) {
    const one = missing.length === 1;
    add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: one ? 'Falta en la copia: ' : 'Faltan en la copia: ' }), someNames(missing) + '. Si la nube está sincronizando, espera a que acabe. ' + (one ? 'Si el original sigue en tu carpeta, al actualizar se vuelve a cifrar.' : 'Los que sigan en tu carpeta se vuelven a cifrar al actualizar.'))));
  }
  if (c.lapsed.size) {
    const one = c.lapsed.size === 1;
    const [[path, when]] = c.lapsed;
    add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: one ? 'Se ha perdido la última versión de: ' : 'Se ha perdido la última versión de ' + nf(c.lapsed.size, 0) + ': ' }), someNames([...c.lapsed.keys()]) + '. No está en tu carpeta ni en la copia. ' + (one ? 'Era del ' + dateTime(when) + (c.files.has(path) ? ', y queda una anterior, del ' + dateTime(c.files.get(path).mtime) : '') + '.' : 'De cada uno queda una anterior.') + ' Si la copia está en Google Drive, mira en su papelera.'),
      c.held ? null : el('div', { class: 'fila' }, button('Entendido, quitar el aviso', () => { s.report = null; return c.alone(async () => { const motor = new Motor(true); try { await c.refresh(motor); c.lapsed.clear(); await c.saveIndex(motor); } finally { motor.close(); } }).then(() => { rememberCopy(c, s.auto); renderCopy(); }, (e) => { toast(explain(e)); renderCopy(); }); }, { class: 'b chico' }))));
  }
  if (!r && c.unread.length) add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: c.unreadCount === 1 ? 'La última vez quedó uno sin copiar: ' : 'La última vez quedaron ' + nf(c.unreadCount, 0) + ' sin copiar: ' }), someNames(c.unread, c.unreadCount) + '. Actualiza la copia para volver a intentarlo.' + (c.full ? ' La última vez que se copió todo fue el ' + dateTime(c.full) + '.' : ''))));
  if (r && r.failed.length) add(failures('No se han podido copiar:', r.failed));
  if (r && r.noLast) add(el('p', { class: 'ayuda', text: 'No se ha podido guardar aparte el índice de la vez anterior. La copia está bien, pero sin ese respaldo.' }));
  const lost = r ? r.lost.filter((p) => missingEnc(s, p)) : []; // de los demás queda una versión anterior, y ya se ha dicho
  if (lost.length) {
    const one = lost.length === 1;
    add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: one ? 'Falta en la copia: ' : 'Faltan en la copia: ' }), someNames(lost) + (one ? '. Alguien lo ha borrado de «' : '. Alguien los ha borrado de «') + c.dest.name + (one ? '», y tampoco está ya en tu carpeta.' : '», y tampoco están ya en tu carpeta.') + ' Si la copia está en Google Drive, mira en su papelera.'),
      el('div', { class: 'fila' }, button(one ? 'Quitarlo de la lista' : 'Quitarlos de la lista', () => { r.lost = []; return s.copy.alone(() => c.remove(lost)).then(() => { rememberCopy(c, s.auto); renderCopy(); }, (e) => toast(explain(e))); }, { class: 'b chico' }))));
  }
  if (c.before.length) add(el('div', { class: 'aviso suave' }, el('p', null, el('strong', { text: 'El cambio de clave se quedó a medias. ' }), 'La copia ya se abre con la nueva, pero quedan ficheros con la de antes. Al actualizar se termina.'), el('div', { class: 'fila' }, button('Terminarlo ahora', () => copyTask(async (task) => { s.checked = await c.alone(() => c.rekey(task)); }), { class: 'b chico' }))));
  if (s.checked) add(s.checked.length ? failures('Estos no están bien:', s.checked) : el('p', { text: s.rekeyed && !s.verified ? 'Todos los ficheros se abren con ella.' : 'Comprobada: todos los ficheros se abren y nadie los ha tocado.' }));
  if (s.matched) {
    const x = s.matched;
    if (x.differ.length) add(el('div', { class: 'aviso' }, el('p', null, el('strong', { text: x.differ.length === 1 ? 'Uno no es igual: ' : nf(x.differ.length, 0) + ' no son iguales: ' }), someNames(x.differ) + '. ' + (x.differ.length === 1 ? 'Tiene' : 'Tienen') + ' el mismo tamaño y la misma fecha que en la copia, pero ' + (x.differ.length === 1 ? 'ha' : 'han') + ' cambiado por dentro. Al copiar los cambios se guarda también lo de antes.'), el('div', { class: 'fila' }, button('Copiar los cambios', () => updateNow(s), { class: 'b chico' }))));
    if (x.failed.length) add(failures('No se han podido comparar:', x.failed));
    add(el('p', { text: (x.same ? 'Comparados enteros: ' + plural(x.same, 'fichero es igual', 'ficheros son iguales') + ' en tu carpeta y en la copia.' : 'No hay ninguno igual en los dos sitios.') + (x.news.length ? ' ' + plural(x.news.length, 'es nuevo o ha cambiado, y falta copiarlo', 'son nuevos o han cambiado, y falta copiarlos') + '.' : '') + (x.away.length ? ' ' + plural(x.away.length, 'ya solo está en la copia', 'ya solo están en la copia') + '.' : '') }));
  }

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
    c.held ? null : c.source ? button('Actualizar la copia', () => updateNow(s), { class: first ? 'b principal-b' : 'b', icon: 'carpeta' }) : button('Elegir la carpeta original y actualizar', () => chooseSource(s, true), { icon: 'carpeta' }),
    button('Cerrar', () => { closeCopy(); renderCopies(); show('copias'); }, null))), c.source && !c.held ? watchBlock(s) : null);
  part = rest; // aquí, en medio, va la lista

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
      button('Comprobar que todo se abre', () => copyTask(async (task) => { s.report = s.matched = null; s.checked = await c.alone(() => c.all(task, null), true); s.verified = true; }), { class: 'b chico', icon: 'bien' }),
      c.source ? button('Comparar con tu carpeta', () => matchNow(s), { class: 'b chico', icon: 'carpeta' }) : null,
      button('Cambiar la clave', () => changeCopyKey(s), { class: 'b chico', icon: 'llave' }))));
  }
  place();
}
const missingEnc = (s, path) => { const f = s.copy.files.get(path); return !!f && !s.copy.there.has(f.file); };

const hasEnc = (s, f) => !s.loose || s.copy.has(f.enc); // si solo se lee, puede que no estén todos
function fileButtons(f, name, s, see) {
  if (!hasEnc(s, f)) return el('button', { type: 'button', class: 'redondo', 'aria-label': 'Copiar el nombre que tiene ' + name + ' en la copia', title: 'Copiar su nombre en la copia', onclick: () => copy(baseName(f.enc)) }, icon('copiar'));
  return [see && previewKind(f.name, f.size) ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Ver ' + name, title: 'Ver sin guardar', onclick: see }, icon('ver')) : null,
    el('button', { type: 'button', class: 'redondo', 'aria-label': 'Guardar ' + name, title: 'Guardar', onclick: () => { for (const d of $$('#ventana[open]')) d.close(); saveOne(f, s); } }, icon('guardar'))];
}
function showVersions(path, s) {
  const list = s.copy.old.filter((f) => f.path === path).sort((a, b) => b.mtime - a.mtime || b.until - a.until).map((f) => ({ name: path, as: baseName(dated(path, f.mtime)), size: f.size, mtime: f.mtime, enc: f.file, inner: f.inner }));
  ask('Versiones anteriores', [el('p', { text: '«' + baseName(path) + '» ha cambiado desde que está en la copia. Así estaba antes:' }),
    el('ul', { class: 'lista' }, list.map((f, i) => { const when = 'Del ' + dateTime(f.mtime); return el('li', null, el('div', { class: 'nombre' }, el('span', { text: when }), s.loose ? el('small', { text: baseName(f.enc) }) : null), el('span', { class: 'cuanto', text: bytes(f.size) }), fileButtons(f, 'la versión del ' + dateTime(f.mtime), s, () => preview(i, s, list))); }))],
  [{ label: 'Hecho', value: null, main: true }]);
}

function printCopySheet(s) {
  S.result = { outputs: [{ id: s.copy.id, name: s.copy.dest.name }], folder: true, key: s.key, phrase: !!asWords(s.key), code: s.code, how: copyHow(s.copy), when: s.rekeyed ? Date.now() : s.copy.updated || Date.now() };
  try { printSheet(); } finally { S.result = null; }
}
