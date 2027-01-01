/* ---------- Cifrar automáticamente lo nuevo ----------
 * Mientras una copia está abierta, y la página también. Chrome y Edge avisan cuando cambia algo en la carpeta; por si
 * acaso, además se mira cada cierto tiempo. Nada se cifra hasta que lleva unos segundos quieto: puede estar todavía
 * copiándose o descargándose. */
const SETTLE = 4000;
function startWatch(s) {
  if (s.watch || !s.copy.source || s.copy.held) return;
  const w = s.watch = { note: 'Vigilando.', seen: '' };
  s.trouble = '';
  w.soon = (ms) => { clearTimeout(w.timer); w.timer = setTimeout(() => checkSource(s), ms); };
  if (window.FileSystemObserver) {
    w.observer = new FileSystemObserver(() => w.soon(SETTLE));
    w.observer.observe(s.copy.source, { recursive: true }).catch(() => {});
  }
  w.every = setInterval(() => w.soon(0), w.observer ? 300000 : 60000);
  w.soon(0);
  watchTitle();
}
function stopWatch(s, trouble) {
  const w = s.watch;
  if (!w) return;
  s.watch = null;
  s.trouble = trouble || '';
  clearTimeout(w.timer);
  clearInterval(w.every);
  if (w.observer) w.observer.disconnect();
  if (w.task && !trouble) w.task.cancel();
  watchTitle();
}
/* En la pestaña se ve si está vigilando, aunque se esté en otra. Y queda apuntado, solo para esta pestaña: si al cargar la
 * página sigue ahí, es que se cortó. */
const WATCHING = 'cipher.vigilando';
function watchTitle() {
  const on = !!(S.copy && S.copy.watch);
  document.title = 'Cipher' + (on ? ': vigilando ' + S.copy.copy.name : S.copy && S.copy.trouble ? ': ha dejado de vigilar' : '');
  try { if (on) sessionStorage.setItem(WATCHING, '1'); else sessionStorage.removeItem(WATCHING); } catch (e) { /* sin almacenamiento */ }
}
function watchWasCut() { // el navegador puede cerrar por dentro una pestaña olvidada para ahorrar memoria, y la recarga al volver
  try { if (!sessionStorage.getItem(WATCHING)) return; sessionStorage.removeItem(WATCHING); } catch (e) { return; }
  note('Cipher ha dejado de vigilar tu carpeta porque la página se ha vuelto a cargar.' + (document.wasDiscarded ? ' Ha sido el navegador, para ahorrar memoria.' : '') + ' Abre otra vez la copia para seguir.');
}
function watchNote(s, text) {
  s.watch.note = text;
  const p = $('#vigila');
  if (p && S.copy === s) p.textContent = text;
}
async function checkSource(s) {
  const w = s.watch;
  if (!w || w.task) return;
  if (S.task) { w.soon(SETTLE); return; } // primero, lo que esté en marcha
  const task = w.task = new Task({ start() {}, phase(title, detail) { if (s.watch === w && w.writing) watchNote(s, detail && !s.veiled ? title + ' ' + detail : title + '.'); } });
  let paint = false;
  try {
    const { found, failed, news, away } = await s.copy.look(task);
    const seen = news.map((f) => [f.path, f.size, f.mtime]).join('|');
    if (news.length && seen !== w.seen) { watchNote(s, 'Ha llegado algo nuevo. Esperando a que termine de copiarse.'); w.again = true; } else if (news.length) {
      w.writing = true;
      await bringUpToDate(s, task);
      const bad = s.report.failed.map((f) => f.path).join('|');
      paint = !!(s.report.done || s.report.moved) || bad !== w.bad;
      w.bad = bad;
      if (s.report.done) w.last = Date.now();
    } else if (s.gone) { // ¿se ha borrado algo de la carpeta, o ha vuelto?
      const gone = away.filter((p) => !missingEnc(s, p));
      if (gone.join('|') !== [...s.gone].join('|')) { Object.assign(s, { gone: new Set(gone), empty: !found.length && !failed.length }); paint = true; }
    }
    if (!news.length && !s.copy.more && failed.map((f) => f.path).join('|') !== s.copy.unread.join('|')) { s.copy.unread = failed.map((f) => f.path); paint = true; }
    w.seen = seen;
  } catch (e) {
    if (e.code === 'BUSY') w.again = true;
    else if (e.code !== 'ABORTED') { stopWatch(s, e.name === 'NotFoundError' ? NO_FOLDER : explain(e)); paint = true; }
  } finally {
    w.writing = false;
    w.task = null;
    for (const m of task.motors) m.close();
  }
  if (S.copy !== s) return;
  if (s.watch === w) {
    if (w.again) { w.again = false; w.soon(SETTLE); } else watchNote(s, 'Vigilando.' + (w.last ? ' Lo último se cifró a las ' + new Date(w.last).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) + '.' : s.copy.unreadCount || s.copy.missing.length ? '' : ' No hay nada pendiente.') + (s.copy.unreadCount ? ' ' + plural(s.copy.unreadCount, 'fichero no se ha podido copiar', 'ficheros no se han podido copiar') + '.' : '') + (s.copy.missing.length ? ' ' + plural(s.copy.missing.length, 'fichero falta', 'ficheros faltan') + ' en la copia.' : ''));
  }
  if (paint && current === 'copias') repaintCopy();
}
/* Repinta sin que se note: ni pierde el sitio, ni lo que se esté escribiendo o eligiendo en el buscador, que no se toca. */
function repaintCopy() {
  const at = document.activeElement;
  const label = at && at.closest('#v-copias') && (at.getAttribute('aria-label') || at.textContent);
  const y = scrollY;
  renderCopy(true);
  scrollTo(0, y);
  if (at && at !== document.body && at.isConnected) return;
  const same = label && $$('#v-copias button').find((b) => (b.getAttribute('aria-label') || b.textContent) === label);
  if (same) same.focus({ preventScroll: true });
}
function watchBlock(s) {
  const c = s.copy;
  const on = el('input', { type: 'checkbox', role: 'switch', checked: !!s.watch });
  on.onchange = () => {
    s.auto = on.checked;
    if (s.auto) startWatch(s); else stopWatch(s);
    rememberCopy(c, s.auto);
    repaintCopy();
  };
  return el('div', { class: 'vigilar' }, el('label', { class: 'palanca' }, on, el('span', { class: 'riel' }), el('b', { text: 'Cifrar automáticamente lo nuevo' })),
    s.trouble ? el('div', { class: 'aviso' }, el('p', null, el('strong', { text: 'Cipher ha dejado de vigilar la carpeta. ' }), s.trouble)) : null,
    s.watch ? el('p', { id: 'vigila', class: 'ayuda', role: 'status', text: s.watch.note })
      : el('p', { class: 'ayuda', text: 'Mientras tengas abierta esta copia, lo que metas en «' + c.source.name + '» se cifrará solo, a los pocos segundos.' }));
}

/* Para volver a ver la copia que se ocultó al rato de no tocar nada, hay que escribir su clave. */
function unveil(s) {
  return withKey(s.copy.name, 'Ver', null, (key) => copyTask(async (task) => {
    for (const k of [key, asPhrase(key)].filter(Boolean)) {
      for (const l of s.copy.locks) {
        progress.start(s.copy.id, stretchTime(l.kdf), 0);
        progress.key(stretchTime(l.kdf));
        const m = await stretch(l.kdf, k, 3, task);
        const same = C.hex(m) === C.hex(l.master);
        C.wipe(m);
        if (same) { s.veiled = false; return; }
      }
    }
    throw new C.CipherError('BAD_KEY');
  }));
}
