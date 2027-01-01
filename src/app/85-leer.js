/* ---------- Una copia que solo se lee ----------
 * En el móvil, y en Firefox y Safari, no se hacen copias, pero se ven. Sus .enc salen de aquí:
 *   distant  una carpeta a la que el navegador da acceso (Chrome, en Android). La puede recordar, como en el ordenador
 *   given    los que se eligen en una ventana del navegador, sueltos o con su carpeta
 *   kept     los que se han guardado en el dispositivo, tal cual, cifrados
 * S.copy, entonces, lleva `loose: true` y dos cosas más: `index`, el fichero indice.enc, y `shelf`, la ficha de lo que haya
 * guardado de esa copia en el dispositivo. */

/* Lee un fichero de principio a fin, una sola vez. */
async function pour(file, sink, tick) {
  const reader = file.stream().getReader();
  let held = [];
  let size = 0;
  let done = 0;
  for (;;) {
    const r = await reader.read();
    if (!r.done) { held.push(r.value); size += r.value.length; }
    if (size && (r.done || size > 4e6)) { // de 4 en 4 MB: escribir a cada trocito es mucho más lento
      await sink.write(held.length === 1 ? held[0] : C.concat(...held));
      done += size;
      held = [];
      size = 0;
      if (tick) tick(done, file.size);
    }
    if (r.done) return;
  }
}
/* En el móvil, lo que está en la nube se descarga cada vez que se abre, y puede que solo se deje leer seguido. El motor lee a
 * saltos, así que antes se trae entero, todavía cifrado. Si es enorme, no: no cabría en la memoria. */
async function near(file) {
  if (!isMobile || !file.size || file.size > 3e8) return file;
  try {
    if (file.size < 3e7) return new Blob([await file.arrayBuffer()]);
    const sink = new MemorySink();
    await pour(file, sink);
    return sink.finish();
  } catch (e) { throw e.name === 'NotReadableError' ? new C.CipherError('NO_REACH') : e; }
}

/* Una carpeta del móvil. Cada una se mira una vez y se recuerda: ahí, buscar un fichero por su nombre es recorrerla entera. Si
 * está en la nube, la primera vez puede salir vacía o a medias, sin que el navegador lo avise: cuando falta algo, se vuelve a
 * mirar un poco después. */
const PATIENCE = [500, 1000, 2000, 3000];
class Distant {
  constructor(root) { this.root = root; this.seen = new Map(); } // carpeta -> { names, tries }
  async read(folder) {
    const dir = folder ? await this.find(folder.slice(0, -1)) : this.root;
    const names = new Map();
    if (dir && dir.kind === 'directory') for await (const h of dir.values()) names.set(h.name, h);
    return names;
  }
  start(folder, tries, names) {
    names.catch(() => this.seen.delete(folder)); // la próxima vez, desde el principio
    this.seen.set(folder, { names, tries });
    return names;
  }
  list(folder) { return this.seen.has(folder) ? this.seen.get(folder).names : this.start(folder, 0, this.read(folder)); }
  later(folder, old) { // la espera es una sola para todos los que la pidan
    const x = this.seen.get(folder);
    if (!x || x.names !== old) return this.list(folder);
    return x.tries < PATIENCE.length ? this.start(folder, x.tries + 1, wait(PATIENCE[x.tries]).then(() => this.read(folder))) : null;
  }
  async find(path) {
    const folder = folderOf(path);
    for (let names = this.list(folder); names; names = this.later(folder, names)) {
      const h = (await names).get(baseName(path));
      if (h) return h;
    }
    return null;
  }
}
/* La copia que hay en la carpeta elegida: ella misma, o la que tenga dentro. */
async function lookFor(dir, task) {
  for (let i = 0; ; i++) {
    const at = new Distant(dir); // cada vez, desde el principio: también las de dentro pueden haber salido vacías
    const now = await task.or(at.list(''));
    if (now.has(INDEX)) return dir;
    const inside = [];
    const folders = [...now.values()].filter((h) => h.kind === 'directory').sort((a, b) => /^Copia de /.test(b.name) - /^Copia de /.test(a.name));
    for (const h of folders.slice(0, 40)) if ((await task.or(at.list(h.name + '/'))).has(INDEX)) inside.push(h);
    if (inside.length === 1) return inside[0];
    if (inside.length) return ask('¿Qué copia?', [], inside.map((h) => ({ label: h.name, value: h })));
    if (i === PATIENCE.length) throw new C.CipherError([...now.keys()].some((n) => /\.enc$/i.test(n)) ? 'NO_INDEX' : 'NOT_COPY');
    await task.or(wait(PATIENCE[i]));
  }
}

/* ---------- Elegir la copia ---------- */
let receiver = null; // a quién van los ficheros que se elijan en la ventana del navegador
function pickFiles(input, to) { receiver = to; $(input).click(); }
function receivePicked(list) {
  const to = receiver || (S.copy && S.copy.loose ? giveFiles : openChosen);
  receiver = null;
  to(list);
}
/* `after`, si se da, recibe la copia cuando ya está abierta. */
async function openFolder(after) {
  if (!window.showDirectoryPicker) { pickFiles('#entrada-copia-carpeta', (list) => openChosen(list, after)); return; }
  const dir = await pickFolder('copia', 'read');
  if (dir) openDistant(dir, after);
}
let filesFirst = false; // si se ha usado, esa parte sale ya abierta
function openFiles(after) { filesFirst = true; pickFiles('#entrada-copia', (list) => openChosen(list, after)); }

async function openDistant(dir, after) {
  const found = await copyTask((task) => {
    task.show.phase('Mirando la carpeta', 'Si está en la nube, puede tardar unos segundos.');
    return lookFor(dir, task).catch((e) => { if (e.code === 'NO_INDEX' || e.code === 'NOT_COPY') return e; throw e; });
  });
  if (found instanceof Error) wrongFolder(found, after);
  else if (found) openLoose({ name: found.name.replace(/^Copia de /, ''), dir: found }, after);
}
function wrongFolder(e, after) {
  ask('Ahí no está la copia', [el('p', { text: e.message }), el('p', { text: 'Elige entera la carpeta de la copia, que suele llamarse «Copia de…». Si acabas de hacer la copia, espera a que termine de subirse a la nube.' })],
    [{ label: 'Elegir otra carpeta', value: null, main: true, check: () => { openFolder(after); return true; } }, { label: 'Cancelar', value: null }]);
}
/* Los .enc que van con un índice, con sus rutas desde donde está él. */
function around(index, list) {
  const base = folderOf(index.path || '');
  return list.filter((x) => x !== index && (x.path || '').startsWith(base)).map(({ file, path }) => ({ file, path: (path || file.name).slice(base.length) }));
}
/* Lo elegido en la ventana del navegador: [{ file, path }] */
async function openChosen(list, after) {
  const all = list.filter(({ file }) => file.name === INDEX);
  if (!all.length) {
    const some = list.filter(({ file }) => /\.enc$/i.test(file.name));
    if (list.some(({ path }) => path.includes('/'))) { wrongFolder(new C.CipherError(some.length ? 'NO_INDEX' : 'NOT_COPY'), after); return; }
    if (!some.length) { toast('Esos ficheros no son de una copia. Los suyos terminan en «.enc».'); return; }
    ask('Falta «indice.enc»', [el('p', { text: 'Es el que sabe cómo se llama cada fichero y en qué carpeta va. Elígelo también, o elige todos los de la copia a la vez.' })],
      [{ label: 'Volver a elegir', value: null, main: true, check: () => { openFiles(after); return true; } }, { label: some.length === 1 ? 'Abrir solo ese' : 'Abrir solo esos', value: null, check: () => { receive(some); return true; } }]);
    return;
  }
  const where = (x) => baseName(folderOf(x.path).slice(0, -1));
  const index = all.length === 1 ? all[0] : await ask('¿Qué copia?', [], all.map((x) => ({ label: where(x) || dateTime(x.file.lastModified), value: x })));
  if (index) openLoose({ name: where(index).replace(/^Copia de /, ''), index: index.file, list: around(index, list) }, after);
}

/* ---------- Abrirla ---------- */
/* El índice, con la clave que se escriba o con las cerraduras de una copia ya abierta. */
async function readIndex(task, file, key) {
  const motor = task.motor();
  const caches = [new Map(), new Map()];
  try {
    const p = typeof key === 'string' ? await openForgiving(motor, { file, info: await C.inspect(file) }, { key }, caches, task) : await motor.call('open', { source: file, creds: { masters: key } });
    return await FolderCopy.fromIndex(motor, p, file);
  } finally { motor.close(); for (const c of caches) for (const m of c.values()) C.wipe(m); }
}
/* from: { name } y, según de dónde salga, { dir }, { index, list } o { index, shelf }. `prepare` pide lo que falte al pulsar «Abrir». */
async function openLoose(from, after, prepare) {
  let opened = null;
  const run = (key) => copyTask(async (task) => {
    progress.start(S.nextId, typeof key === 'string' ? stretchTime(C.LEVELS.alto.kdf) : 1, 0);
    progress.phase('Un momento');
    const distant = from.dir ? new Distant(from.dir) : null;
    if (distant) {
      const h = await task.or(distant.find(INDEX));
      if (!h) throw new DOMException('', 'NotFoundError');
      from.index = await h.getFile();
    }
    if (!from.shelf) from.index = await task.or(near(from.index));
    const copy = await readIndex(task, from.index, key);
    const shelf = (await shelves()).find((x) => x.id === C.hex(copy.id)) || null;
    Object.assign(copy, { distant, kept: from.shelf ? await keptFiles(from.shelf.dir, !from.shelf.count) : null });
    opened = openedCopy(copy, { loose: true, index: from.index, shelf });
    if (from.list) await give(opened, from.list);
    if (from.dir) await rememberCopy({ id: copy.id, name: copy.name, source: null, dest: from.dir, updated: copy.updated });
  });
  const known = S.copy && S.copy.loose ? S.copy.copy.masters : []; // si es la misma que ya estaba abierta, no hay que volver a escribir la clave
  if (!known.length || await run(known) === 'BAD_KEY') await withKey(from.name, 'Abrir', prepare, run, after ? 'Ya no se abre con la clave de antes. Si la has cambiado en el ordenador, escribe la nueva.' : '');
  if (after && opened && S.copy === opened) after(opened);
}
/* El índice que se ha abierto en «Cifrar o abrir», con los ficheros que se eligieron a la vez. */
async function showIndex(p, list) {
  const copy = FolderCopy.parse(await (await entryBlob(S.session.motor, p.sid, 0)).text());
  const index = p.item.file;
  if (S.copy && !S.copy.loose && await ask('Ya tienes abierta otra copia', [el('p', { text: 'Para ver esta hay que cerrar la de ' + S.copy.copy.name + '.' })], [{ label: 'Cerrarla y ver esta', value: 'ok', main: true }, { label: 'Cancelar', value: null }]) !== 'ok') { copy.wipe(); startOver(); return; }
  startOver();
  const s = openedCopy(copy, { loose: true, index, shelf: (await shelves()).find((x) => x.id === C.hex(copy.id)) || null });
  const { error } = await give(s, list);
  s.look = null;
  await renderCopies();
  show('copias');
  focusTitle('t-copias');
  if (error) toast('Alguno no se ha podido usar. ' + error.message);
}

/* Añade a la copia los .enc elegidos. Se reconocen por su sitio o por su nombre. Si alguno no se reconoce y falta alguno, puede que
 * sea ese con otro nombre: se abre para verlo. */
async function give(s, list) {
  const c = s.copy;
  const all = [...[...c.files].map(([path, f]) => Object.assign({ path }, f)), ...c.old];
  const placed = list.some(({ path }) => path.includes('/')); // vienen con su carpeta
  const exact = new Map(all.map((f) => [f.file, f]));
  const named = new Map();
  for (const f of all) { const n = baseName(f.file); named.set(n, named.has(n) ? null : f); }
  const found = [];
  const odd = [];
  let error = null;
  const take = (f, file) => { c.given = c.given || new Map(); c.given.set(f.file, file); found.push(f); };
  for (const { file, path } of list) {
    if (file.name === INDEX || !/\.enc$/i.test(file.name)) continue;
    const f = (placed && exact.get(path)) || named.get(file.name);
    if (!f && file.name === LAST_INDEX) continue;
    if (f) take(f, file); else odd.push(file);
  }
  if (all.some((f) => !c.has(f.file))) for (const [n, file] of odd.entries()) try {
    if (n === 20) toast('Mirando qué es cada fichero…');
    const p = await s.motor.call('open', { source: await near(file), creds: { masters: c.masters } });
    await s.motor.call('close', { sid: p.sid });
    const [e] = p.entries;
    const f = all.find((x) => (x.inner || x.path) === e.name && x.size === e.size && x.mtime === e.mtime);
    if (!f) throw new C.CipherError('NOT_THIS_COPY');
    take(f, file);
  } catch (e) { if (e.code === 'ABORTED') break; error = e.code === 'BAD_KEY' ? new C.CipherError('NOT_THIS_COPY') : e; }
  return { found, error };
}
async function giveFiles(list) { // más ficheros para la que está abierta
  const s = S.copy;
  const c = s.copy;
  const { found, error } = await give(s, list);
  if (S.copy !== s) return;
  if (!found.length) { if (error) toast(error.message); return; }
  s.look = Object.assign({}, s.look, { have: [...c.files.values()].some((f) => !c.has(f.file)), folder: '', query: '', kind: '', date: '', view: '', places: new Map() });
  renderLoose(s);
  focusTitle('t-copias');
  if (error) toast('Alguno no se ha podido usar. ' + error.message);
  const i = found.length === 1 ? s.files.findIndex((f) => f.enc === found[0].file) : -1;
  if (i >= 0 && previewKind(s.files[i].name, s.files[i].size)) preview(i, s);
}

/* ---------- Guardarla en el dispositivo ----------
 * Los .enc tal como están en la copia, en el almacenamiento privado que el navegador reserva a esta web, y al lado una ficha con
 * lo que hace falta para enseñarla en la lista. Es para no tener que elegirla cada vez, y para verla sin conexión: si el
 * navegador necesita sitio, puede borrarla. */
let canKeep = isMobile && canRemember && !!(navigator.storage && navigator.storage.getDirectory) && !!window.FileSystemFileHandle && 'createWritable' in FileSystemFileHandle.prototype;
if (canKeep) navigator.storage.getDirectory().catch(() => { canKeep = false; }); // en una ventana privada puede no haber sitio
const SHELVES = 'copias';
const CARD = 'ficha.json';
async function shelfOf(id, create) { return (await (await navigator.storage.getDirectory()).getDirectoryHandle(SHELVES, { create })).getDirectoryHandle(id, { create }); }
async function shelves() { // [{ id, dir, name, updated, when, count, size }]
  const out = [];
  if (canKeep) try {
    for await (const [id, dir] of (await (await navigator.storage.getDirectory()).getDirectoryHandle(SHELVES)).entries()) {
      try { out.push(Object.assign(JSON.parse(await (await fileAt(dir, CARD)).text()), { id, dir })); } catch (e) { /* se cortó antes de empezar */ }
    }
  } catch (e) { /* no hay ninguna */ }
  return out;
}
async function keptFiles(dir, careful) { // .enc -> lo que lo da. Con cuidado, sin los que un corte dejó vacíos
  const out = new Map();
  await walk(dir, async (path, h) => { if (path !== INDEX && path !== CARD && (!careful || (await h.getFile()).size)) out.set(path, h); });
  return out;
}
/* Guarda un fichero. Hasta que no está entero no sustituye al que hubiera. Si falla no se borra nada: puede que otro intento, de
 * después de cancelar este, ya lo haya guardado bien. */
async function keepFile(root, path, file, tick) {
  let handle = null;
  let w = null;
  try {
    await pour(file, { async write(b) {
      if (!w) { const { dir, name } = await placeOf(root, path, true); handle = await dir.getFileHandle(name, { create: true }); w = await handle.createWritable(); }
      await w.write(b);
    } }, tick);
    await w.close();
  } catch (e) { if (w) await w.abort().catch(() => {}); throw e; }
  if ((await handle.getFile()).size !== file.size) throw new DOMException('', 'NotReadableError');
}
/* Qué hay ya guardado, por su ruta: lo dice el índice que se guardó con ello. Si se ha cambiado la clave no se abre, y no vale nada. */
async function keptState(c, dir) {
  const motor = new Motor(true);
  const had = new Map();
  try {
    const files = await keptFiles(dir);
    const p = await motor.call('open', { source: await fileAt(dir, INDEX), creds: { masters: c.masters } });
    const was = FolderCopy.parse(await (await entryBlob(motor, p.sid, 0)).text());
    for (const [path, f] of was.files) if (files.has(f.file) && (await files.get(f.file).getFile()).size > f.size) had.set(path, Object.assign({}, f));
    was.wipe();
  } catch (e) { /* nada */ } finally { motor.close(); }
  return had;
}
async function keepHere(s) {
  const c = s.copy;
  const id = C.hex(c.id);
  const list = [...c.files].map(([path, f]) => Object.assign({ path }, f)).filter((f) => c.has(f.file));
  const had = s.shelf ? await keptState(c, s.shelf.dir) : new Map();
  const mark = (f) => [f.size, f.mtime, f.made || ''].join('|');
  const good = new Map([...had.values()].map((f) => [f.file, mark(f)]));
  const isGood = (f) => good.get(f.file) === mark(f);
  const todo = list.filter((f) => !isGood(f));
  const size = todo.reduce((a, f) => a + f.size, 0);
  const { quota, usage } = await navigator.storage.estimate().catch(() => ({}));
  if (quota && size * 1.1 > quota - usage) {
    await ask('No cabe en este dispositivo', [el('p', { text: 'Hacen falta ' + bytes(size) + ', y el navegador deja usar ' + bytes(Math.max(0, quota - usage)) + '.' }), el('p', { text: 'Ábrela desde su carpeta cuando la necesites: se descarga solo lo que mires. O elige unos cuantos ficheros, con «indice.enc», y guarda solo esos.' })], [{ label: 'Entendido', value: null, main: true }]);
    return;
  }
  if ((!s.shelf || size > 2e8) && await ask('¿Guardarla en este dispositivo?', [
    el('p', { text: 'Son ' + plural(todo.length, 'fichero', 'ficheros') + ', ' + bytes(size) + '. Si la copia está en la nube, se descargan ahora: mejor con wifi.' }),
    el('p', { text: 'Se guardan cifrados, como están en la copia. Desde ese momento la abrirás solo con su clave, también sin conexión.' }),
    el('p', { class: 'ayuda', text: 'Las versiones anteriores no se guardan. Y no cuentes con esta como única copia: si falta sitio, el navegador puede borrarla.' })],
  [{ label: 'Guardarla', value: 'ok', main: true }, { label: 'Ahora no', value: null }]) !== 'ok') return;
  await copyTask(async (task) => {
    const awake = navigator.wakeLock ? await navigator.wakeLock.request('screen').catch(() => null) : null; // que no se apague a medias
    const failed = [];
    try {
      navigator.storage.persist().catch(() => {});
      const dir = s.shelf ? s.shelf.dir : await shelfOf(id, true);
      const before = s.shelf;
      const setCard = async (x) => { await keepFile(dir, CARD, new Blob([JSON.stringify(Object.assign({}, x, { dir: undefined }))])); s.shelf = Object.assign(x, { id, dir }); };
      const card = (o) => setCard({ name: c.name, updated: c.updated, when: Date.now(), count: o.length, size: o.reduce((a, f) => a + f.size, 0) });
      // Si se corta, se verá lo que haya dado tiempo a guardar. Con los nombres a la vista, lo que cambia ocupa el sitio de lo de antes
      if (!s.shelf) await keepFile(dir, INDEX, s.index);
      if (!s.shelf || (!c.hidden && todo.length)) await card([]);
      const made = new Set();
      const title = 'Guardando en este dispositivo';
      const m = meter(task.show, c.id, title, todo);
      if (todo.length) task.show.phase(title, plural(todo.length, 'fichero', 'ficheros')); // el primero puede tardar en llegar
      await inLanes(task, todo, async (motor, f) => {
        for (let i = 0; ; i++) {
          try { await task.or(keepFile(dir, f.file, await task.or(c.far(f.file)), (d, t) => { task.check(); m.at(f, d / t); })); made.add(f.file); break; } catch (e) {
            if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
            if (i < 2 && PASSING.includes(e.name)) { await wait(500 * 4 ** i); task.check(); continue; }
            failed.push({ path: f.path, error: e.name === 'NotReadableError' ? new C.CipherError('NO_REACH') : e });
            break;
          }
        }
        m.end(f);
      });
      task.check();
      if (failed.length && !made.size) { if (before) await setCard(before); throw failed[0].error; } // no se ha podido traer ninguno: lo que había se queda como estaba
      task.show.phase('Terminando');
      const now = new Set([...c.files.values()].filter((f) => made.has(f.file) || isGood(f)).map((f) => f.file));
      // De lo que no se ha podido traer vale lo que ya había, aunque sea de antes. El índice de aquí dice cuál es
      const files = new Map(c.files);
      const late = new Set();
      for (const { path } of failed) {
        const f = had.get(path);
        if (f && !now.has(f.file)) { files.set(path, f); late.add(path); }
      }
      for (const path of late) now.add(files.get(path).file);
      if (late.size) {
        const own = new FolderCopy(Object.assign({}, c, { files, late }));
        await writeEnc(task.motor(), dir, INDEX, [own.indexEntry()], c.locks);
      } else await keepFile(dir, INDEX, s.index);
      if (!late.size) s.index = await fileAt(dir, INDEX);
      const out = [...(await keptFiles(dir)).keys()].filter((name) => !now.has(name)); // lo que ya no está en la copia, o ha cambiado y no se ha podido traer
      for (const name of out) await eraseAt(dir, name);
      await dropEmpty(dir, out.map(folderOf));
      c.kept = await keptFiles(dir);
      await card([...files.values()].filter((f) => c.kept.has(f.file)));
      s.checked = failed.length ? failed : null;
      if (!failed.length) c.given = c.distant = null; // desde ahora se lee de aquí
      toast(failed.length ? 'Guardada, pero ' + (failed.length === 1 ? 'falta un fichero.' : 'faltan ' + nf(failed.length, 0) + ' ficheros.') + (late.size ? ' De lo que no ha llegado se queda lo que ya tenías.' : '') : todo.length ? 'Guardada en este dispositivo.' : 'Ya estaba al día.');
    } finally { if (awake) awake.release().catch(() => {}); }
  });
}
/* Vuelve a mirar la copia de verdad, que habrá cambiado desde el ordenador, y guarda lo nuevo. */
async function refreshHere(s) {
  const id = C.hex(s.copy.id);
  const after = (now) => { if (C.hex(now.copy.id) === id) keepHere(now); else toast('Esa es otra copia. La que tenías guardada se queda como estaba.'); };
  const r = (await rememberedCopies()).find((x) => x.id === id);
  if (r && !(await permission(r.dest, 'read', 'de la copia'))) { openLoose({ name: r.name, dir: r.dest }, after); return; }
  ask('Poner al día', [el('p', { text: 'Elige otra vez la copia, la que se actualiza desde el ordenador. Aquí se guardará solo lo nuevo.' })], [
    canPickFolder ? { label: 'Elegir la carpeta', value: null, main: true, check: () => { openFolder(after); return true; } } : null,
    { label: 'Elegir los ficheros', value: null, main: !canPickFolder, check: () => { openFiles(after); return true; } }, { label: 'Cancelar', value: null }].filter(Boolean));
}
async function dropShelf(x) {
  if (await ask('¿Quitarla de este dispositivo?', [el('p', { text: 'Se borra lo que hay guardado aquí de la copia de ' + x.name + (x.count ? ': ' + plural(x.count, 'fichero', 'ficheros') + ', ' + bytes(x.size) : '') + '. La copia de verdad sigue donde estaba.' })], [{ label: 'Quitarla', value: 'ok', main: true }, { label: 'Dejarla', value: null }]) !== 'ok') return false;
  try { await (await (await navigator.storage.getDirectory()).getDirectoryHandle(SHELVES)).removeEntry(x.id, { recursive: true }); } catch (e) { if (e.name !== 'NotFoundError') { toast(explain(e)); return false; } }
  toast('Quitada de este dispositivo.');
  return true;
}

/* ---------- En pantalla ---------- */
function renderLoose(s) {
  const c = s.copy;
  const all = [...c.files.values()];
  const here = all.filter((f) => c.has(f.file)).length;
  const shut = () => { closeCopy(); renderCopies(); show('copias'); };
  const more = (label, cls) => button(label, () => pickFiles('#entrada-copia', giveFiles), { class: cls, icon: 'fichero' });
  const main = el('div', { class: 'principal resultado' }, el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: 'Copia de ' + c.name }),
    el('p', { class: 'entrada', text: plural(all.length, 'fichero', 'ficheros') + ', ' + bytes(c.size) + '.' + (c.updated ? ' Actualizada el ' + dateTime(c.updated) + '.' : '') })));
  if (!here && all.length) main.append(block(el('p', { text: 'Esto es solo el índice, la lista de lo que hay. Para ver los ficheros, elígelos también. Puedes marcar varios a la vez.' }), more('Elegir los ficheros', 'b principal-b')));

  const rest = el('div', { class: 'principal resultado' });
  if (s.checked) rest.append(failures('No se han podido guardar:', s.checked));
  if (c.late.size) rest.append(block(el('h3', { text: c.late.size === 1 ? 'Uno es de antes' : nf(c.late.size, 0) + ' son de antes' }), el('p', { text: 'La última vez no se ' + (c.late.size === 1 ? 'pudo' : 'pudieron') + ' descargar, y se ve cómo ' + (c.late.size === 1 ? 'estaba' : 'estaban') + ': ' + someNames([...c.late]) + '. Pulsa «Poner al día» para volver a intentarlo.' })));
  if (here && here < all.length) {
    rest.append(block(el('h3', { text: 'Faltan ficheros' }), el('p', { text: (c.kept ? 'Aquí hay ' : 'Has elegido ') + nf(here, 0) + ' de ' + nf(all.length, 0) + '. De los demás se ve solo el nombre.' }), more('Elegir más ficheros', 'b')));
  }
  if (c.kept) {
    rest.append(block(el('h3', { text: 'Guardada en este dispositivo' }), el('p', { text: 'Está cifrada, como en la carpeta de la que salió, y se ve también sin conexión. Si haces cambios en el ordenador, aquí no llegan solos.' }),
      el('div', { class: 'fila' }, button('Poner al día', () => refreshHere(s), { icon: 'carpeta' }), c.given ? button('Guardar los que he añadido', () => keepHere(s), { icon: 'guardar' }) : null,
        button('Quitar de este dispositivo', async () => { if (await dropShelf(s.shelf)) shut(); }, { icon: 'papelera' }))));
  } else if (canKeep && here) {
    const [title, text, label] = !s.shelf ? ['Tenerla a mano', (c.distant ? 'Si la carpeta está en la nube, cada fichero se descarga cuando lo miras. ' : '') + 'Guárdala en este dispositivo, cifrada como está, y la próxima vez la abrirás solo con su clave, también sin conexión.', 'Guardar en este dispositivo']
      : s.shelf.count ? ['La de este dispositivo', 'La que tienes guardada aquí es del ' + dateTime(s.shelf.updated || s.shelf.when) + '. Puedes ponerla como esta.', 'Poner al día la guardada']
        : ['Se quedó a medias', 'En este dispositivo hay solo una parte. Puedes seguir donde se quedó.', 'Seguir guardando'];
    rest.append(block(el('h3', { text: title }), el('p', { text }), button(label, () => keepHere(s), { icon: 'guardar' })));
  }
  rest.append(block(canCopy ? el('p', { class: 'ayuda', text: 'Así solo se ve. Para actualizarla o recuperar ficheros a la vez, ciérrala, pulsa «Abrir una copia» y elige su carpeta.' }) : null, button('Cerrar la copia', shut, null)));

  s.explorer = explorer(s);
  const seal = receipt(c.id, null, 'La matrícula de esta copia, en dibujo. Sirve para reconocerla entre otras y no hay que guardarla.', copyHow(c));
  const narrow = matchMedia('(max-width: 940px)').matches; // en el móvil, primero lo que hay en ella
  seal.classList.add('al-final');
  if (!narrow) main.append(...rest.children);
  $('#v-copias').replaceChildren(main, ...(narrow ? [s.explorer.node, rest, seal] : [seal, s.explorer.node]));
  s.explorer.restore();
  s.explorer.watchBack();
}

/* En Android, el botón de atrás sale de la página, y habría que volver a abrir la copia. Aquí sube de carpeta (`up`) y, si ya no hay
 * más arriba, la cierra. El navegador deja pedirlo desde 2024; en los demás, no cambia nada. */
let back = null;
function backButton(s, up) {
  if (back) back.destroy();
  back = null;
  if (!isAndroid || !window.CloseWatcher || !s || !s.loose || S.copy !== s) return;
  back = new CloseWatcher();
  back.onclose = () => {
    back = null;
    if (S.copy !== s) return;
    if (current !== 'copias') { show('copias'); backButton(s, up); } else if (s.look.folder) up(); else { closeCopy(); renderCopies(); show('copias'); }
  };
}

/* La pantalla «Copias» cuando no hay ninguna abierta. */
async function renderReading() {
  const kept = await shelves();
  const all = new Map(kept.map((x) => [x.id, { id: x.id, name: x.name, shelf: x }]));
  for (const r of await rememberedCopies()) all.set(r.id, Object.assign({ id: r.id, name: r.name }, all.get(r.id), { folder: r }));
  if (S.copy) return; // se ha abierto una mientras se leía
  const list = [...all.values()].sort((a, b) => byName.compare(a.name, b.name));
  const shortDate = (ms) => new Date(ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  const main = el('div', { class: 'principal resultado' }, el('div', null, el('h2', { id: 't-copias', tabindex: '-1', text: list.length ? 'Tus copias' : 'Ver una copia' }),
    el('p', { class: 'entrada', text: 'Abre aquí una copia hecha en el ordenador para entrar en sus carpetas, buscar y ver las fotos. Solo se lee: no cambia nada en ella.' })));
  if (list.length) {
    main.append(el('ul', { class: 'lista' }, list.map((x) => el('li', null, Seal.of(C.unhex(x.id), 1, 'mini'),
      el('div', { class: 'nombre' }, el('span', { text: x.name }), el('small', { text: x.shelf ? 'En este dispositivo, ' + (x.shelf.count ? 'como estaba el ' + shortDate(x.shelf.updated || x.shelf.when) : 'a medias') : 'En «' + x.folder.dest.name + '»' })),
      button('Abrir', () => (x.shelf ? openShelf(x.shelf) : openLoose({ name: x.name, dir: x.folder.dest }, null, () => permission(x.folder.dest, 'read', 'de la copia'))), { class: 'b chico' }),
      el('button', { type: 'button', class: 'redondo', 'aria-label': 'Quitar la copia de ' + x.name, title: 'Quitar de aquí. La copia no se borra', onclick: async () => {
        if (x.shelf && !(await dropShelf(x.shelf))) return;
        await forgetCopy(x.id);
        renderCopies();
        if (!x.shelf) toast('Quitada de la lista. La copia sigue en su carpeta.');
      } }, icon('quitar'))))));
  }
  const help = button('Más ayuda para verla' + (isMobile ? ' en el móvil' : ''), () => openHelp('ayuda-movil'), { class: 'b texto' });
  const steps = (...list) => el('ol', { class: 'pasos' }, list.filter(Boolean).map((text) => el('li', { text })));
  const byFiles = [steps('Pulsa «Elegir los ficheros» y busca la carpeta «Copia de…».', isAndroid ? 'Mantén el dedo en un fichero hasta que se marque. Después, en el menú ⋮, pulsa «Seleccionar todo».' : isApple ? 'Pulsa ⋯, después «Seleccionar», y marca todos.' : 'Marca todos: Ctrl + A, o ⌘ + A en un Mac.', 'Confirma y escribe la clave de la copia.'),
    button('Elegir los ficheros', () => openFiles(), { class: canPickFolder ? 'b' : 'b principal-b', icon: 'fichero' })];
  main.append(canPickFolder ? block(el('h3', { text: list.length ? 'Abrir otra' : 'Elige su carpeta' }),
    isAndroid ? steps('Pulsa «Elegir la carpeta». Se abre una ventana de Android.', 'Si la copia está en la nube, abre el menú ☰ de esa ventana y toca tu nube, por ejemplo Drive.', 'Entra en la carpeta de la copia, que suele llamarse «Copia de…», pulsa «Usar esta carpeta» y acepta el permiso que pide.', 'Escribe la clave de la copia.')
      : steps(isApple ? 'Pulsa «Elegir la carpeta» y busca la carpeta «Copia de…», en el dispositivo o en tu nube.' : 'Pulsa «Elegir la carpeta» y busca la carpeta «Copia de…».', isApple ? 'Entra en ella y pulsa «Abrir».' : '', 'Escribe la clave de la copia.'),
    button('Elegir la carpeta', () => openFolder(), { class: 'b principal-b', icon: 'carpeta' }),
    el('details', { class: 'mas', open: filesFirst }, el('summary', { text: isMobile ? '¿No sale tu nube, o no te deja?' : '¿No te deja elegir la carpeta?' }), el('div', { class: 'bloque' }, byFiles)), help)
    : block(el('h3', { text: list.length ? 'Abrir otra' : 'Elige sus ficheros' }), byFiles, isMobile ? el('p', { class: 'ayuda', text: 'Este navegador no deja elegir una carpeta entera. En Android lo hacen Chrome y Firefox, y en el iPad y el iPhone, Safari, si están actualizados.' }) : null, help));
  main.append(block(el('h3', { text: 'Hacer copias' }), el('p', { text: 'Se hacen con Chrome o Edge, en un ordenador. ' + (isMobile ? 'En el móvil no: si se cortase una escritura, un fichero podría quedar a medias.' : 'Este navegador no deja escribir en una carpeta.') }), button('Cómo se hace una copia', () => openHelp('ayuda-copia'), { class: 'b texto' })));
  const aside = el('aside', { class: 'comprobante solo-ancho' }, Seal.of(S.nextId, 0), el('h3', { text: 'Se descifra solo lo que miras' }), el('p', { class: 'ayuda', text: 'Cipher lo hace en la memoria del dispositivo. No deja nada descifrado en él, salvo lo que tú guardes.' }), howBlock('Con qué se cifra', { kdf: C.LEVELS.alto.kdf }));
  $('#v-copias').replaceChildren(main, aside);
}
async function openShelf(x) {
  try { openLoose({ name: x.name, index: await fileAt(x.dir, INDEX), shelf: x }); } catch (e) { toast(e.name === 'NotFoundError' ? 'El navegador ha borrado lo que había guardado. Vuelve a elegir la copia.' : explain(e)); renderCopies(); }
}
