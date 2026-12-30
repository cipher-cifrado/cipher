/* ---------- Pantallas ---------- */
const VIEWS = ['inicio', 'proceso', 'resultado', 'copias', 'buzon', 'ayuda'];
let current = 'inicio';
function show(view) {
  current = view;
  for (const v of VIEWS) $('#v-' + v).hidden = v !== view;
  const tab = ['copias', 'buzon', 'ayuda'].includes(view) ? view : 'inicio';
  for (const b of $$('.menu [data-vista]')) if (b.dataset.vista === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  $('.menu').inert = view === 'proceso';
  $('#borrar-todo').hidden = view === 'proceso' || !anythingToWipe();
  scrollTo(0, 0);
  for (const s of Seal.all) if (s.cv.isConnected && s.cv.offsetParent) s.draw();
}
const focusTitle = (id) => { const h = document.getElementById(id); if (h) h.focus({ preventScroll: true }); };

/* Ventana con una pregunta. Devuelve el valor del botón pulsado, o null si se cierra. */
function ask(title, body, actions) {
  return new Promise((resolve) => {
    const d = $('#ventana');
    let value = null;
    const close = (v) => { value = v; d.close(); };
    d.replaceChildren(el('div', null, el('h2', { id: 't-ventana', text: title }), ...body,
      el('div', { class: 'fila' }, actions.map((a) => button(a.label, async () => { if (a.check && !(await a.check())) return; close(a.value); }, { class: 'b' + (a.main ? ' principal-b' : ''), autofocus: a.main })))));
    d.onclose = () => { d.replaceChildren(); resolve(value); };
    d.showModal();
  });
}

/* ---------- Progreso: el sello se va grabando ---------- */
const processSeal = new Seal($('#sello-proceso'));
const progress = {
  start(id, kdfMs, size, double) {
    const dataMs = (size / (double ? 1.5e8 : 6e8)) * 1000 + 40;
    this.share = kdfMs / (kdfMs + dataMs); // qué parte del dibujo corresponde a preparar la clave
    this.id = id;
    this.p = 0;
    this.goal = 0;
    this.kdf = null;
    processSeal.set(id, 0);
    cancelAnimationFrame(this.frame);
    const step = () => {
      if (this.kdf) this.goal = this.share * (1 - Math.exp(-2.2 * ((performance.now() - this.kdf.t0) / this.kdf.ms))) * 1.09;
      this.goal = Math.min(1, this.goal);
      this.p += (this.goal - this.p) * 0.22;
      processSeal.set(this.id, Math.min(0.995, this.p));
      this.frame = requestAnimationFrame(step);
    };
    if (!reduced.matches) step();
  },
  phase(title, detail) {
    if ($('#fase').textContent !== title) $('#fase').textContent = title;
    $('#detalle').textContent = detail || '';
  },
  key(ms) { this.kdf = { t0: performance.now(), ms }; this.phase('Preparando la clave', 'Este paso es lento a propósito: así cuesta mucho más adivinarla.'); },
  data(title, done, total, fraction) { // fraction: cuánto va hecho de todo lo que no es preparar la clave
    this.kdf = null;
    this.goal = this.share + (1 - this.share) * fraction;
    this.phase(title, total > 2e6 ? bytes(done) + ' de ' + bytes(total) : '');
  },
  stop() { cancelAnimationFrame(this.frame); },
};
function startTask() {
  const task = new Task();
  S.task = task;
  showError(null);
  show('proceso');
  $('#fase').focus({ preventScroll: true });
  return task;
}
function endTask() { progress.stop(); S.task = null; lastTouch = Date.now(); } // si ha tardado mucho, que no se borre el resultado nada más salir

/* ---------- Cifrar ---------- */
function suggestedName(items) {
  if (S.name && !separate()) return S.name;
  if (!items.length) return 'mensaje';
  if (items.length === 1) return safePart(baseName(items[0].path));
  const tops = new Set(items.map((i) => (i.path.includes('/') ? i.path.slice(0, i.path.indexOf('/')) : '')));
  return tops.size === 1 && !tops.has('') ? safePart([...tops][0]) : items.length + ' ficheros';
}
function toEntries(items, text) {
  const names = uniqueNames(items.map((i) => i.path));
  return [...(text ? [{ kind: 'note', data: te.encode(text) }] : []), ...items.map((i, k) => ({ name: names[k], type: i.file.type, mtime: i.file.lastModified, data: i.file }))];
}

/* Avisa si la clave es fácil. Devuelve si se puede seguir con ella. */
async function strongEnough(key, createPhrase) {
  if (keyBits(key) >= 40) return true;
  const v = await ask('Esa clave es fácil de adivinar', [el('p', { text: verdict(keyBits(key)).text + ' Quien consiga lo cifrado puede probar claves sin límite. Una frase de seis palabras al azar no se adivina.' })],
    [{ label: 'Crear una frase', value: 'frase', main: true }, { label: 'Cifrar igualmente', value: 'seguir' }]);
  if (v === 'frase') createPhrase();
  return v === 'seguir';
}

async function encryptNow() {
  const key = S.to ? '' : ui.clave.value;
  if (!S.to && !(S.phrase && S.phrase.text === key) && !(await strongEnough(key, useNewPhrase))) return;
  const items = S.items.slice();
  const text = hasText() ? ui.texto.value : '';
  const groups = separate() ? items.map((i) => [i]) : [items];
  const total = items.reduce((a, i) => a + i.file.size, 0);
  let handle = null;
  if (groups.length === 1 && total > BIG && window.showSaveFilePicker) {
    try { handle = await showSaveFilePicker({ suggestedName: suggestedName(items) + '.enc' }); } catch (e) { return; }
  }
  const level = C.LEVELS[ui.maximo.checked ? 'maximo' : 'alto'];
  let kdf = Object.assign({ salt: C.random(16) }, level.kdf);
  const task = startTask();
  const outputs = [];
  let sink = null;
  let code = '';
  try {
    progress.start(S.nextId, S.to ? 1 : stretchTime(kdf), total, level.suite === 2);
    const locks = [];
    if (S.to) locks.push({ type: 'mailbox', publicKey: S.to.publicKey });
    else {
      progress.key(stretchTime(kdf));
      let master;
      for (;;) {
        try { master = await stretch(kdf, key, 3, task); break; } catch (e) { // poca memoria: se baja un escalón
          if (e.code !== 'MEMORY' || kdf.p1 <= 65536) throw e;
          kdf = Object.assign({}, kdf, { p1: kdf.p1 / 2 });
        }
      }
      locks.push({ type: 'password', master, kdf, keyfile: S.keyfile && S.keyfile.digest });
      if (ui.recuperacion.checked) {
        code = C.newRecoveryCode();
        const k = Object.assign({ salt: C.random(16) }, C.RECOVERY_KDF);
        locks.push({ type: 'password', master: await stretch(k, code, 3, task), kdf: k, recovery: true });
      }
    }
    let before = 0;
    for (const group of groups) {
      task.check();
      const id = outputs.length ? C.random(16) : S.nextId;
      progress.id = id;
      sink = handle ? new FileSink(handle) : new MemorySink();
      const size = group.reduce((a, i) => a + i.file.size, 0) + text.length;
      const tick = (title, from, to) => (d, t) => progress.data(title, Math.min(total, before + (d / t) * size), total, (before + (from + (to - from) * (d / t)) * size) / Math.max(1, total + text.length));
      const m = task.motor();
      const r = await m.call('create', { entries: toEntries(group, text), locks, suite: level.suite, created: Date.now(), id }, {
        chunk: (c) => sink.write(c),
        progress: tick('Cifrando', 0, 0.65),
      });
      const blob = await sink.finish();
      await m.call('check', { source: blob }, { progress: tick('Comprobando que se abre', 0.65, 1) });
      m.close();
      before += size;
      outputs.push({ id: r.id, blob, name: suggestedName(group), saved: !!handle });
      sink = null;
    }
    S.result = {
      kind: 'cifrado', outputs, code, key, phrase: !!S.phrase && S.phrase.text === key, message: !items.length, files: items.length,
      keyfile: S.to ? null : S.keyfile, to: S.to, onDisk: !!handle, lowered: kdf.p1 < level.kdf.p1, max: level.suite === 2, when: Date.now(),
    };
    S.nextId = C.random(16);
    endTask();
    renderSealed();
  } catch (e) {
    task.cancel();
    endTask();
    if (sink) await sink.abort();
    show('inicio');
    render();
    if (e.code !== 'ABORTED') showError(e, { text: e.detail ? '(' + e.detail + ')' : '' });
  }
}

/* Los campos para poner una clave nueva fuera del formulario principal (buzones, cambiar la clave). */
function keyFields(id, label) {
  const opts = { type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' };
  const key = el('input', Object.assign({ id, 'aria-describedby': id + '-nota' }, opts));
  const again = el('input', Object.assign({ id: id + '-2' }, opts));
  const note = el('p', { class: 'ayuda', id: id + '-nota', 'aria-live': 'polite' });
  const second = el('div', { class: 'todo', hidden: true }, el('label', { for: id + '-2', text: 'Repítela' }), el('div', { class: 'campo' }, again));
  const say = (text, wrong) => { note.textContent = text; note.classList.toggle('ojo', !!wrong); };
  const changed = () => { say(key.value ? verdict(keyBits(key.value)).text : ''); second.hidden = !key.value || key.type === 'text'; };
  const eye = button('Ver', () => { key.type = key.type === 'password' ? 'text' : 'password'; eye.lastChild.textContent = key.type === 'text' ? 'Ocultar' : 'Ver'; changed(); }, { class: 'b texto' });
  const phrase = button('Crear una frase por mí', () => { key.value = newPhrase(prefs.words).text; if (key.type === 'password') eye.click(); else changed(); }, { class: 'b chico', icon: 'dado' });
  const recovery = el('input', { type: 'checkbox', role: 'switch' });
  key.oninput = changed;
  return {
    nodes: [el('div', { class: 'todo' }, el('label', { for: id, text: label }), el('div', { class: 'campo' }, key, eye)), note, phrase, second,
      el('label', { class: 'palanca' }, recovery, el('span', { class: 'riel' }), el('b', { text: 'Crear también un código de recuperación' }))],
    inputs: [key, again],
    createPhrase: () => phrase.click(),
    get key() { return key.value; },
    get recovery() { return recovery.checked; },
    valid() {
      if (!key.value) { say('Falta la clave.', true); key.focus(); return false; }
      if (!second.hidden && again.value !== key.value) { say(again.value ? 'Las dos claves no coinciden.' : 'Falta repetir la clave.', true); again.focus(); return false; }
      return true;
    },
  };
}
/* Las cerraduras de esos casos: la clave y, si se pide, un código de recuperación. */
async function makeLocks(key, recovery, level, task) {
  const kdf = Object.assign({ salt: C.random(16) }, level.kdf);
  progress.key(stretchTime(kdf));
  const locks = [{ type: 'password', master: await stretch(kdf, key, 3, task), kdf }];
  if (!recovery) return { locks, code: '' };
  const code = C.newRecoveryCode();
  const cheap = Object.assign({ salt: C.random(16) }, C.RECOVERY_KDF);
  locks.push({ type: 'password', master: await stretch(cheap, code, 3, task), kdf: cheap, recovery: true });
  return { locks, code };
}

/* ---------- Frase creada por la aplicación ---------- */
function useNewPhrase() {
  S.phrase = newPhrase(prefs.words);
  ui.clave.value = S.phrase.text;
  setKeyVisible(true);
  render();
  ui.clave.focus();
}
function setKeyVisible(on) {
  ui.clave.type = on ? 'text' : 'password';
  $('#ver-clave').textContent = on ? 'Ocultar' : 'Ver';
  $('#ver-clave').setAttribute('aria-pressed', String(on));
}
