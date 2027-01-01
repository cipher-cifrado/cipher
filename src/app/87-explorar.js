/* ---------- Lo que hay en la copia: carpetas, miniaturas y buscador ----------
 * Sirve para una copia con su carpeta, para la que solo se lee (s.loose) y para lo que haya en un cifrado abierto (s.session,
 * con la lista en s.entries).
 * s.look recuerda cómo se está mirando, para que siga igual al actualizar la copia o al volver a esta pantalla.
 * Los nombres salen del índice, ya descifrado. Las miniaturas, de los ficheros: se descifra el que se ve en pantalla y,
 * en cuanto está la miniatura, se suelta. */
const GROUPS = {
  foto: ['Fotos', 'foto', 'jpg jpeg jfif png gif webp avif heic heif bmp ico svg tif tiff psd dng cr2 cr3 nef arw orf rw2 raf'],
  video: ['Vídeos', 'video', 'mp4 m4v mov webm ogv avi mkv wmv mpg mpeg 3gp mts m2ts flv'],
  musica: ['Música', 'musica', 'mp3 m4a aac ogg oga opus wav flac wma aiff mid amr'],
  documento: ['Documentos', 'fichero', 'pdf doc docx odt rtf xls xlsx ods csv ppt pptx odp txt md epub pages numbers key'],
  otro: ['Otros', 'fichero', ''],
};
const GROUP_OF = new Map(Object.entries(GROUPS).flatMap(([g, x]) => x[2].split(' ').map((ext) => [ext, g])));
const groupOf = (name) => GROUP_OF.get(extension(name)) || 'otro';
const ORDERS = {
  nombre: ['Nombre', (a, b) => a.n - b.n], // ya vienen en ese orden
  recientes: ['Más recientes', (a, b) => b.mtime - a.mtime || a.n - b.n],
  antiguos: ['Más antiguos', (a, b) => a.mtime - b.mtime || a.n - b.n],
  grandes: ['Más grandes', (a, b) => b.size - a.size || a.n - b.n],
};
const BATCH = 120; // cuántos se ponen de golpe. Los siguientes, al ir bajando
const KEEP = matchMedia('(pointer: coarse)').matches ? 100 : 300; // miniaturas que se guardan
const THUMB = 320; // píxeles de lado
const THUMB_FROM = 4e7; // de un fichero mayor no se hace miniatura: habría que descifrarlo entero
const onData = () => { const n = navigator.connection; return !!n && (n.saveData || n.type === 'cellular'); }; // cada miniatura descarga la foto entera
const monthYear = (ms) => { const t = new Date(ms).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }); return t[0].toUpperCase() + t.slice(1); };

/* Una imagen, o el principio de un vídeo, en un cuadrado pequeño. */
async function squareOf(blob, kind) {
  const cv = el('canvas', { width: THUMB, height: THUMB });
  const g = cv.getContext('2d');
  g.imageSmoothingQuality = 'medium';
  const draw = (node, w, h) => { // llena el cuadrado, y lo que sobra queda fuera
    const scale = THUMB / Math.min(w, h);
    g.drawImage(node, (THUMB - w * scale) / 2, (THUMB - h * scale) / 2, w * scale, h * scale);
    return cv;
  };
  const whole = kind === 'imagen' && await createImageBitmap(blob).catch(() => null);
  if (whole) try { return draw(whole, whole.width, whole.height); } finally { whole.close(); } // sin esperar a que el navegador suelte la foto entera
  const url = URL.createObjectURL(blob);
  const node = kind === 'video' ? el('video', { muted: true, playsinline: true, preload: 'auto' }) : el('img'); // los SVG, con <img>
  try {
    await new Promise((resolve, reject) => {
      const late = setTimeout(reject, 15000);
      const end = (f) => () => { clearTimeout(late); f(); };
      node.onerror = end(reject);
      if (kind === 'video') {
        node.muted = true;
        node.onloadeddata = () => { if (!node.videoWidth) { end(reject)(); return; } node.onseeked = end(resolve); node.currentTime = Math.min(1, (node.duration || 0) / 3); };
      } else node.onload = end(resolve);
      node.src = url;
    });
    return draw(node, node.videoWidth || node.naturalWidth || THUMB, node.videoHeight || node.naturalHeight || THUMB);
  } finally { URL.revokeObjectURL(url); node.removeAttribute('src'); if (kind === 'video') node.load(); }
}
/* Las miniaturas: tres a la vez, las de lo que se está viendo, y guardando solo las últimas. En una copia que está en la nube
 * cada una es una descarga, y puede fallar o quedarse a medias sin que nadie lo diga. Por eso la que tarda deja pasar a otra, y
 * la que no sale se vuelve a pedir mientras siga a la vista. */
const TURNS = 3;
const SLOW = 8000; // ms. Desde aquí no se la espera para empezar otra
const LOST = (size, n) => (2e4 + size / 200) * (n + 1); // ms. Desde aquí se da por perdida: 20 s, y lo que tardaría a 200 KB por segundo. Cada vez, más
const AFLOAT = 6e7; // lo que pueden sumar cuando son más de tres, para no llenar la memoria
const AGAIN = [2, 5, 15, 30, 60]; // segundos hasta volver a pedirla
class Thumbs {
  constructor(s) { Object.assign(this, { s, made: new Map(), seen: new Map(), wanted: new Set(), doing: new Map(), tries: new Map(), motors: [], n: 0, slow: 0 }); }
  static key(f) { return [f.enc || f.sid + '-' + f.index, f.size, f.mtime, f.made || ''].join('|'); }
  static possible(f) { const pv = f.size > 0 && f.size <= THUMB_FROM && previewKind(f.name, f.size); return pv && (pv.kind === 'imagen' || pv.kind === 'video') ? pv : null; }
  /* paint(miniatura) cuando esté, paint(null, true) mientras se espera y paint(null) si no la va a haber */
  want(f, paint) {
    const k = Thumbs.key(f);
    const have = this.made.get(k);
    if (have === null) return; // no la tiene
    this.seen.set(k, { f, paint });
    if (!have) { paint(null, true); this.ask(k); return; }
    this.made.delete(k); // pasa a ser la última usada
    this.made.set(k, have);
    paint(have);
  }
  leave(f) { const k = Thumbs.key(f); for (const m of [this.seen, this.wanted, this.tries]) m.delete(k); }
  leaveAll() { for (const m of [this.seen, this.wanted, this.tries]) m.clear(); }
  ask(k) { if (!this.closed && this.seen.has(k) && !this.made.has(k) && !this.doing.has(k)) { this.wanted.add(k); this.pump(); } }
  pump() {
    while (this.wanted.size && !this.closed && this.doing.size - this.slow < TURNS) {
      const [k] = this.wanted;
      const x = this.seen.get(k);
      const load = [...this.doing.values()].reduce((a, size) => a + size, x.f.size);
      if (this.doing.size >= TURNS && (load > AFLOAT || this.doing.size >= 3 * TURNS)) return;
      this.wanted.delete(k);
      this.doing.set(k, x.f.size);
      this.run(k, x);
    }
  }
  async run(k, { f, paint }) {
    const { copy, session } = this.s;
    if (!session && this.motors.length < TURNS) this.motors.push(new Motor(true));
    const motor = session ? session.motor : this.motors[this.n++ % TURNS];
    let late = 0;
    let lost;
    const timer = setTimeout(() => { late = 1; this.slow++; this.pump(); }, SLOW);
    const work = this.make(f, session || { copy, motor }).then((cv) => this.keep(k, cv, paint)); // aunque llegue cuando ya no se la esperaba
    const ok = await Promise.race([work, new Promise((r) => { lost = setTimeout(r, LOST(f.size, this.tries.get(k) || 0)); })]).catch(() => false);
    clearTimeout(timer);
    clearTimeout(lost);
    this.slow -= late;
    this.doing.delete(k);
    if (this.closed) return;
    if (!ok) this.later(k);
    this.pump();
  }
  keep(k, cv, paint) { // cv, null: no la tiene
    if (this.closed || this.made.has(k)) { if (cv) cv.width = 0; return true; }
    this.made.set(k, cv);
    (this.seen.get(k) || { paint }).paint(cv); // puede que ahora esté en otro hueco
    for (const [old, c] of this.made) { // lo que hace rato que no se ve
      if (this.made.size <= KEEP) break;
      this.made.delete(old);
      if (c) { c.remove(); c.width = 0; }
    }
    return true;
  }
  async make(f, from) {
    const pv = Thumbs.possible(f);
    let blob;
    try { blob = await reading(from, f, (sid, i) => entryBlob(from.motor, sid, i, pv.type)); } catch (e) {
      if (BROKEN.includes(e.code) && !(from.copy && from.copy.distant)) return null; // de la nube puede haber llegado a medias
      throw e;
    }
    return squareOf(blob, pv.kind).catch(() => null); // este navegador no lo entiende
  }
  later(k) {
    const box = this.seen.get(k);
    const n = this.tries.get(k) || 0;
    if (!box) return; // ya no se ve. Al volver a ella se pide otra vez
    if (n === AGAIN.length) { box.paint(null); return; }
    this.tries.set(k, n + 1);
    setTimeout(() => this.ask(k), AGAIN[n] * 1000);
  }
  end() {
    this.closed = true;
    this.leaveAll();
    for (const m of this.motors) m.close();
    for (const c of this.made.values()) if (c) { c.remove(); c.width = 0; }
    this.made.clear();
  }
}
function dropThumbs(s) { if (s.thumbs) s.thumbs.end(); s.thumbs = null; }

/* El bloque entero. `refresh` lo pone al día sin tocar lo que se esté escribiendo o eligiendo arriba. */
function explorer(s) {
  const look = s.look = s.look || { folder: '', query: '', kind: '', date: '', month: '', from: '', to: '', order: 'nombre', view: '', have: false, picked: null, places: new Map() };
  const c = s.copy;
  const reader = s.session || s; // de dónde se leen los ficheros
  const own = !s.loose && !s.session; // con la carpeta: se puede recuperar y eliminar
  let all = [];
  let versions = new Map();
  let shown = 0;

  const search = el('input', { type: 'text', id: 'busca', placeholder: 'Buscar por nombre o carpeta', 'aria-label': 'Buscar en la copia', autocomplete: 'off', spellcheck: 'false' });
  const date = el('select', { id: 'busca-fecha', 'aria-label': 'Fecha' });
  const month = el('select', { id: 'busca-mes', 'aria-label': 'Mes' });
  const order = el('select', { id: 'busca-orden', 'aria-label': 'Orden' }, Object.entries(ORDERS).map(([v, x]) => el('option', { value: v, text: x[0] })));
  const from = el('input', { type: 'date', id: 'busca-desde' });
  const to = el('input', { type: 'date', id: 'busca-hasta' });
  const between = el('div', { class: 'fechas' }, el('label', { for: 'busca-desde', text: 'Desde' }), from, el('label', { for: 'busca-hasta', text: 'hasta' }), to);
  const kinds = el('div', { class: 'tipos', role: 'group', 'aria-label': 'Tipo de fichero' });
  const crumbs = el('nav', { class: 'migas', 'aria-label': 'Carpeta' });
  const count = el('p', { class: 'ayuda', role: 'status' });
  const actions = el('div', { class: 'fila' });
  const list = el('ul', { class: 'lista' });
  const mode = (v, label) => button(label, () => { look.view = v; look.places.clear(); fill(); }, { class: 'b chico', icon: v });
  const pick = own ? button('Elegir varios', () => { look.picked = look.picked ? null : new Set(); fill(); }, { class: 'b chico', icon: 'bien' }) : null;
  const picks = el('div', { class: 'elegidos', role: 'status' });
  const views = el('div', { class: 'vistas', role: 'group', 'aria-label': 'Cómo verlo' }, mode('mosaico', 'Miniaturas'), mode('lista', 'Lista'));

  const filtering = () => !!(look.query.trim() || look.kind || look.date || look.have);
  const placeKey = () => look.folder + (filtering() ? '?' : ''); // para volver a cada carpeta por donde se iba
  const limits = () => { // las fechas elegidas, en milisegundos
    if (!look.date) return null;
    const day = (text, plus, none) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text); return m ? new Date(+m[1], m[2] - 1, +m[3] + plus).getTime() : none; };
    if (look.date === 'entre') return [day(look.from, 0, -Infinity), day(look.to, 1, Infinity)];
    const y = +look.date;
    return look.month === '' ? [new Date(y, 0).getTime(), new Date(y + 1, 0).getTime()] : [new Date(y, +look.month).getTime(), new Date(y, +look.month + 1).getTime()];
  };
  const options = (select, list, value) => { select.replaceChildren(...list.map(([v, text]) => el('option', { value: v, text }))); select.value = value; };

  function read() {
    versions = new Map();
    for (const f of c.old) versions.set(f.path, (versions.get(f.path) || 0) + 1);
    all = (s.entries ? s.entries.map((f) => Object.assign({}, f, { group: groupOf(f.name) })) : [...c.files].map(([name, f]) => ({ name, size: f.size, mtime: f.mtime, enc: f.file, inner: f.inner, made: f.made, late: c.late.has(name), group: groupOf(name) }))).sort((a, b) => byName.compare(a.name, b.name));
    all.forEach((f, i) => { const d = new Date(f.mtime); Object.assign(f, { n: i, year: d.getFullYear(), month: d.getMonth() }); });
    if (look.picked) for (const p of look.picked) if (!c.files.has(p)) look.picked.delete(p);
    const ready = all.filter((f) => hasEnc(s, f));
    if (!look.view) look.view = ready.filter((f) => f.group === 'foto').length > ready.length / 3 && !(c.distant && onData()) ? 'mosaico' : 'lista';
    while (look.folder && !all.some((f) => f.name.startsWith(look.folder))) look.folder = look.folder.slice(0, look.folder.lastIndexOf('/', look.folder.length - 2) + 1); // ya no está
  }
  const goUp = () => go(folderOf(look.folder.slice(0, -1)));
  function go(folder) {
    const from = look.folder;
    look.folder = folder;
    fill();
    backButton(s, goUp);
    const back = $$('.carpeta .abre', list).find((b) => from.startsWith(b.dataset.ruta)); // al volver, la carpeta de la que se sale
    const here = back || $('[aria-current]', crumbs);
    if (here) here.focus({ preventScroll: true });
  }

  // ---- cada cosa de la lista
  const seen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!s.thumbs) return; // se ha cerrado u ocultado
      if (!isIntersecting) s.thumbs.leave(target.file);
      else if (!$('canvas', target)) s.thumbs.want(target.file, (cv, coming) => {
        if (!target.isConnected) return;
        target.classList.toggle('viene', !!coming);
        if (cv) { cv.setAttribute('aria-hidden', 'true'); target.append(cv); }
      });
    }
  }, { root: list, rootMargin: '200px' });
  const more = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) add(BATCH); }, { root: list, rootMargin: '900px' });
  const picture = (f) => { // el dibujo de su tipo, y encima la miniatura cuando esté
    const box = el('span', { class: 'hueco', 'data-tipo': f.group }, icon(GROUPS[f.group][1]), el('small', { text: extension(f.name).toUpperCase() }));
    if (hasEnc(s, f) && look.view === 'mosaico' && Thumbs.possible(f)) { box.file = f; seen.observe(box); }
    return box;
  };
  const clock = (f, name) => {
    const n = versions.get(f.name);
    return n ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Versiones anteriores de ' + name, title: plural(n, 'versión anterior', 'versiones anteriores'), onclick: () => showVersions(f.name, s) }, icon('reloj')) : null;
  };
  const folderItem = (d) => {
    const text = [el('span', { text: d.name.replace(HIDDEN, ''), title: d.path.slice(0, -1) }), el('small', { text: plural(d.count, 'fichero', 'ficheros') + (look.view === 'lista' ? ', ' + bytes(d.size) : '') })];
    let mark = null;
    if (look.picked) {
      const inside = all.filter((f) => f.name.startsWith(d.path));
      const n = inside.filter((f) => look.picked.has(f.name)).length;
      mark = el('input', { type: 'checkbox', class: 'marca', 'aria-label': 'Elegir la carpeta ' + d.name });
      mark.checked = n === inside.length;
      mark.indeterminate = n > 0 && n < inside.length;
      mark.onchange = () => { for (const f of inside) if (mark.checked) look.picked.add(f.name); else look.picked.delete(f.name); paintPicks(); };
    }
    return el('li', { class: 'carpeta' }, mark, el('button', { type: 'button', class: 'abre', 'data-ruta': d.path, onclick: () => go(d.path) }, look.view === 'lista' ? icon('carpeta') : el('span', { class: 'hueco' }, icon('carpeta')), el('span', { class: 'nombre' }, text)));
  };
  const fileItem = (f, i) => {
    const cut = f.name.lastIndexOf('/');
    const name = baseName(f.name).replace(HIDDEN, '');
    const gone = s.gone && s.gone.has(f.name);
    const warn = s.session && PROGRAMS.has(extension(f.name)); // en una copia son de uno mismo
    const risky = 'Puede ejecutar programas. Ábrelo solo si te fías de quien lo manda.';
    if (look.picked) {
      const mark = el('input', { type: 'checkbox', class: 'marca' });
      mark.checked = look.picked.has(f.name);
      mark.onchange = () => { if (mark.checked) look.picked.add(f.name); else look.picked.delete(f.name); paintPicks(); };
      const text = el('span', { class: 'nombre' }, el('span', { text: name, title: f.name }), el('small', { text: look.view === 'mosaico' ? bytes(f.size) : cut > 0 && filtering() ? f.name.slice(0, cut) : dateTime(f.mtime) }));
      return el('li', { class: 'elige' }, el('label', { class: 'abre' }, mark, look.view === 'mosaico' ? picture(f) : icon(GROUPS[f.group][1]), text, look.view === 'mosaico' ? null : el('span', { class: 'cuanto', text: bytes(f.size) })));
    }
    if (look.view === 'mosaico') {
      const see = hasEnc(s, f) && previewKind(f.name, f.size);
      return el('li', null, see ? el('button', { type: 'button', class: 'abre', 'aria-label': 'Ver ' + name, title: f.name, onclick: () => preview(i, reader, s.files) }, picture(f)) : el('span', { class: 'abre', title: f.name }, picture(f)),
        el('div', { class: 'rotulo' }, el('div', { class: 'nombre' }, el('span', { text: name, title: f.name }), warn ? el('small', { class: 'ojo', title: risky, text: 'Puede ejecutar programas' }) : el('small', { text: !hasEnc(s, f) ? (c.kept ? 'Sin guardar' : 'Sin elegir') : gone ? 'Solo en la copia' : f.late ? 'De antes' : bytes(f.size) })), clock(f, name), fileButtons(f, name, reader, null)));
    }
    return el('li', null, el('span', { class: warn ? 'ojo' : '' }, icon(warn ? 'aviso' : GROUPS[f.group][1])), el('div', { class: 'nombre' }, el('span', { text: name, title: f.name }), warn ? el('small', { class: 'ojo', text: risky }) : el('small', { text: s.loose && !hasEnc(s, f) ? baseName(f.enc) : (cut > 0 && filtering() ? f.name.slice(0, cut) : dateTime(f.mtime)) + (gone ? '. Ya solo está en la copia' : f.late ? '. Es de antes' : '') })), el('span', { class: 'cuanto', text: bytes(f.size) }),
      clock(f, name), fileButtons(f, name, reader, () => preview(i, reader, s.files)),
      own ? el('button', { type: 'button', class: 'redondo', 'aria-label': 'Eliminar ' + name, title: 'Eliminar', onclick: () => removeFiles(s, [f.name]) }, icon('papelera')) : null);
  };
  let match = []; // lo que cumple los filtros, también lo que hay dentro de las carpetas
  function paintPicks() {
    picks.hidden = !look.picked;
    if (pick) pick.setAttribute('aria-pressed', String(!!look.picked));
    if (!look.picked) { picks.replaceChildren(); return; }
    const names = [...look.picked];
    const total = names.reduce((a, p) => a + c.files.get(p).size, 0);
    const every = match.length && match.every((f) => look.picked.has(f.name));
    const again = picks.contains(document.activeElement) && document.activeElement.textContent;
    picks.replaceChildren(el('b', { text: names.length ? plural(names.length, 'elegido', 'elegidos') + ' (' + bytes(total) + ')' : 'Marca los que quieras' }),
      match.length ? button(every ? 'Quitar estos' : 'Elegir ' + (match.length === 1 ? 'el que hay' : 'los ' + nf(match.length, 0)), () => { for (const f of match) if (every) look.picked.delete(f.name); else look.picked.add(f.name); fill(); }, { class: 'b chico' }) : '',
      names.length ? button('Recuperar', () => recover(s, names), { class: 'b chico', icon: 'guardar' }) : '', names.length ? button('Eliminar', () => removeFiles(s, names), { class: 'b chico', icon: 'papelera' }) : '',
      button('Terminar', () => { look.picked = null; fill(); pick.focus(); }, { class: 'b chico' }));
    if (again) { const same = $$('button', picks).find((b) => b.textContent === again) || $('button', picks); same.focus(); }
  }
  function add(n) { // los siguientes. Por fechas, con el mes delante
    const months = look.order === 'recientes' || look.order === 'antiguos';
    const out = [];
    for (const end = Math.min(s.files.length, shown + n); shown < end; shown++) {
      const f = s.files[shown];
      const m = months && monthYear(f.mtime);
      if (m && (!shown || m !== monthYear(s.files[shown - 1].mtime))) out.push(el('li', { class: 'corte', text: m }));
      out.push(fileItem(f, shown));
    }
    more.disconnect();
    const last = $('.sigue', list);
    if (last) last.remove();
    list.append(...out);
    if (shown < s.files.length) { const next = el('li', { class: 'sigue', 'aria-hidden': 'true' }); list.append(next); more.observe(next); }
  }

  function fill() {
    look.at = placeKey();
    const inside = all.filter((f) => f.name.startsWith(look.folder));

    // --- los controles
    const years = [...new Set(inside.map((f) => f.year))].sort((a, b) => b - a);
    if (/^\d+$/.test(look.date) && !years.includes(+look.date)) years.push(+look.date);
    options(date, [['', 'Cualquier fecha'], ...years.map((y) => [y, y]), ['entre', 'Entre dos fechas']], look.date);
    const byYear = /^\d+$/.test(look.date);
    month.hidden = !byYear;
    between.hidden = look.date !== 'entre';
    if (byYear) {
      const months = [...new Set(inside.filter((f) => f.year === +look.date).map((f) => f.month))].sort((a, b) => a - b);
      if (look.month !== '' && !months.includes(+look.month)) look.month = '';
      options(month, [['', 'Todo el año'], ...months.map((m) => [m, new Date(2026, m, 1).toLocaleDateString('es-ES', { month: 'long' })])], look.month);
    }
    order.value = look.order;
    list.classList.toggle('mosaico', look.view === 'mosaico');
    list.classList.toggle('eligiendo', !!look.picked);
    views.hidden = !!(s.loose && !c.readable);
    [...views.children].forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0) === (look.view === 'mosaico'))));

    // --- lo que cumple
    const words = strip(look.query).split(/\s+/).filter(Boolean);
    const range = limits();
    const found = inside.filter((f) => {
      if (look.have && !hasEnc(s, f)) return false;
      if (range && !(f.mtime >= range[0] && f.mtime < range[1])) return false;
      if (!words.length) return true;
      f.plain = f.plain || strip(f.name);
      return words.every((w) => f.plain.includes(w));
    });
    const totals = {};
    for (const f of found) totals[f.group] = (totals[f.group] || 0) + 1;
    const present = Object.keys(GROUPS).filter((g) => totals[g] || look.kind === g);
    const some = s.loose ? all.filter((f) => hasEnc(s, f)).length : 0;
    const chosen = some < all.length ? some : 0; // si están todos, no hace falta el filtro
    kinds.hidden = present.length < 2 && !look.kind && !chosen;
    const have = el('button', { type: 'button', class: 'b chico', 'aria-pressed': String(look.have), onclick: (e) => { const again = document.activeElement === e.currentTarget; look.have = !look.have; fill(); if (again) kinds.firstChild.focus(); } }, icon('bien'), el('span', { text: c.kept ? 'Los guardados' : 'Los elegidos' }), el('small', { text: nf(chosen, 0) }));
    kinds.replaceChildren(...(chosen ? [have] : []), ...[['', 'Todo', found.length], ...present.map((g) => [g, GROUPS[g][0], totals[g] || 0])].map(([g, label, n]) => el('button', { type: 'button', class: 'b chico', 'aria-pressed': String(look.kind === g), onclick: (e) => { const again = document.activeElement === e.currentTarget; look.kind = g; fill(); if (again) $$('[aria-pressed=true]', kinds).pop().focus(); } }, el('span', { text: label }), el('small', { text: nf(n, 0) }))));
    match = look.kind ? found.filter((f) => f.group === look.kind) : found;

    // --- sin buscar nada, lo de esta carpeta; buscando, también lo de las de dentro
    const folders = new Map();
    s.files = [];
    if (filtering()) s.files = match; else for (const f of match) {
      const cut = f.name.indexOf('/', look.folder.length);
      if (cut < 0) { s.files.push(f); continue; }
      const path = f.name.slice(0, cut + 1);
      const d = folders.get(path) || { path, name: path.slice(look.folder.length, -1), count: 0, size: 0 };
      d.count++;
      d.size += f.size;
      folders.set(path, d);
    }
    s.files.sort(ORDERS[look.order][1]);

    const parts = look.folder.split('/').filter(Boolean);
    crumbs.hidden = !parts.length;
    const names = [c.name, ...parts].map((n) => n.replace(HIDDEN, ''));
    crumbs.replaceChildren(...names.map((name, i) => (i === names.length - 1 ? el('b', { 'aria-current': 'page', tabindex: '-1', text: name }) : [el('button', { type: 'button', class: 'b texto', text: name, onclick: () => go(parts.slice(0, i).map((p) => p + '/').join('')) }), icon('sigue')])).flat());

    const and = folders.size && s.files.length ? ' y ' : '';
    count.textContent = filtering() ? (match.length ? plural(match.length, 'fichero encontrado', 'ficheros encontrados') + ' (' + bytes(match.reduce((a, f) => a + f.size, 0)) + ')' : 'No hay nada así') + (look.folder ? ' en «' + parts[parts.length - 1] + '».' : '.')
      : !all.length ? 'Todavía no hay nada.' : (folders.size ? plural(folders.size, 'carpeta', 'carpetas') : '') + and + (s.files.length ? plural(s.files.length, 'fichero', 'ficheros') : '') + '.';
    actions.replaceChildren(...[
      filtering() ? button('Quitar los filtros', () => { Object.assign(look, { query: '', kind: '', have: false, date: '', month: '', from: '', to: '' }); search.value = from.value = to.value = ''; fill(); search.focus(); }, { class: 'b chico' }) : null,
      filtering() && look.folder ? button('Buscar en toda la copia', () => { look.folder = ''; fill(); search.focus(); }, { class: 'b chico' }) : null,
      own && match.length && match.length < all.length ? button(filtering() ? (match.length === 1 ? 'Recuperarlo' : 'Recuperarlos') : 'Recuperar esta carpeta', () => recover(s, match.map((f) => f.name)), { class: 'b chico', icon: 'guardar' }) : null].filter(Boolean));
    actions.hidden = !actions.children.length || !!look.picked;
    paintPicks();

    // --- y la lista
    if (!s.loose || c.readable) s.thumbs = s.thumbs || new Thumbs(s);
    if (s.thumbs) s.thumbs.leaveAll();
    seen.disconnect();
    more.disconnect();
    shown = 0;
    const was = look.places.get(look.at) || { top: 0, shown: BATCH };
    list.replaceChildren(...[...folders.values()].map(folderItem));
    list.hidden = !folders.size && !s.files.length;
    add(Math.max(BATCH, was.shown));
    list.scrollTop = was.top;
  }

  list.addEventListener('scroll', () => { if (list.isConnected && list.clientHeight) look.places.set(look.at, { top: list.scrollTop, shown }); }, { passive: true });
  const changed = (set) => () => { set(); look.places.delete(placeKey()); list.scrollTop = 0; fill(); };
  search.oninput = changed(() => { look.query = search.value; });
  date.onchange = changed(() => { look.date = date.value; look.month = ''; });
  month.onchange = changed(() => { look.month = month.value; });
  from.onchange = to.onchange = changed(() => { look.from = from.value; look.to = to.value; });
  order.onchange = changed(() => { look.order = order.value; look.places.clear(); });
  search.value = look.query;
  from.value = look.from;
  to.value = look.to;

  read();
  const head = s.loose ? null : el('div', { class: 'fila entre' }, el('h3', { text: s.session ? plural(all.length, 'fichero', 'ficheros') + ', ' + bytes(all.reduce((a, f) => a + f.size, 0)) : 'Lo que hay en la copia' }), el('div', { class: 'fila' }, all.length ? pick : null, views));
  const node = el('section', { class: 'bloque explorador resultado' + (head ? '' : ' seguido'), 'aria-label': head ? null : 'Lo que hay en la copia' }, head,
    all.length ? el('div', { class: 'buscador' }, search, date, month, order) : null, all.length ? between : null, kinds, crumbs, head ? count : el('div', { class: 'cuenta' }, count, views), picks, list, actions);
  if (!all.length) kinds.hidden = true;
  fill();
  return { node, refresh() { read(); fill(); }, watchBack() { backButton(s, goUp); }, restore() { const was = look.places.get(look.at); if (was) list.scrollTop = was.top; } };
}
