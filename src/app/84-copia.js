/* ---------- Copias cifradas de una carpeta ----------
 * Cada fichero va en su propio .enc, de los normales: se puede abrir suelto, con la misma clave, en cualquier sitio.
 * Al lado, «indice.enc» recuerda qué hay en cada uno, cuánto ocupaba y de cuándo era, para cifrar la próxima vez
 * solo lo que haya cambiado. El índice es una comodidad: si se pierde, se rehace abriendo los demás.
 *
 * De la copia no desaparece nada sin pedirlo. Lo que se borra de la carpeta original se conserva, y si un fichero
 * cambia, o llega otro que se llama igual, el .enc que había se guarda como versión anterior. Si solo cambia de sitio o
 * de nombre, no se vuelve a cifrar: se apunta en el índice. */
const INDEX = 'indice.enc';
const LAST_INDEX = 'indice anterior.enc'; // el de la vez anterior, por si el otro se pierde o se estropea
const OLD_FOLDER = 'Versiones anteriores/'; // con los nombres a la vista. Si van ocultos, se quedan donde estaban
// Restos del sistema, de programas abiertos y de descargas a medias
const JUNK = /^(desktop\.ini|thumbs\.db|\.ds_store|~\$.*|\.~lock\..*#|.*\.(crswap|crdownload|opdownload)|\$recycle\.bin|system volume information|\.(trashes|fseventsd|spotlight-v100|temporaryitems)|\.tmp\.drive(down|up)load)$/i;
const RESERVED = new Set([INDEX, LAST_INDEX]);
const MANY = 1000; // rutas sin leer que se apuntan en el índice
const LANES = isMobile ? 3 : 6; // ficheros a la vez
const BROKEN = ['DAMAGED', 'TRUNCATED', 'HEADER', 'NOT_CIPHER'];
// Lo que suele arreglarse esperando un poco: el programa de la nube o el antivirus tienen cogido el fichero
const PASSING = ['NotReadableError', 'InvalidStateError', 'NoModificationAllowedError', 'AbortError', 'UnknownError'];
const HOUR = 3600000;

/* Recorre una carpeta. Si una de dentro no se deja leer, avisa con `fail` y sigue con las demás. */
async function walk(dir, visit, fail, path = '') {
  try {
    for await (const h of dir.values()) {
      if (JUNK.test(h.name)) continue;
      if (h.kind === 'directory') await walk(h, visit, fail, path + h.name + '/'); else await visit(path + h.name, h);
    }
  } catch (e) { if (!path || !fail || e.code === 'ABORTED') throw e; fail(path, e); }
}
async function placeOf(root, path, create) { // la carpeta en la que está (o va) una ruta
  const parts = path.split('/');
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
  return { dir, name: parts[parts.length - 1] };
}
async function fileAt(root, path) { const { dir, name } = await placeOf(root, path, false); return (await dir.getFileHandle(name)).getFile(); }
const plain = (name) => name.normalize('NFC').toLowerCase(); // para comparar nombres como lo hacen Windows y Mac
async function hasFile(dir, name) { try { await dir.getFileHandle(name); return true; } catch (e) { if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') return false; throw e; } }
async function hasFolder(dir, name) { try { await dir.getDirectoryHandle(name); return true; } catch (e) { return false; } }
async function eraseAt(root, path) {
  try { const { dir, name } = await placeOf(root, path, false); await dir.removeEntry(name); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
}
const folderOf = (path) => path.slice(0, path.lastIndexOf('/') + 1); // «Viaje/foto.jpg» -> «Viaje/»
async function dropEmpty(root, folders) { // borra las que hayan quedado vacías, de dentro afuera
  for (let path of new Set(folders)) while (path) {
    try { const { dir, name } = await placeOf(root, path.slice(0, -1), false); await dir.removeEntry(name); } catch (e) { break; } // tiene algo dentro
    path = folderOf(path.slice(0, -1));
  }
}
/* Lo que hay en una carpeta, letra por letra. En Windows, quien pregunta por «foto.jpg» encuentra también «Foto.jpg», y si es
 * para borrar, no da igual cuál de los dos sea. */
class Exact {
  constructor(root) { this.root = root; this.lists = new Map(); }
  async list(folder) {
    if (!this.lists.has(folder)) {
      const dir = folder ? await this.get(folder.slice(0, -1)) : this.root;
      const names = new Map();
      if (dir && dir.kind === 'directory') for await (const h of dir.values()) names.set(h.name, h);
      this.lists.set(folder, names);
    }
    return this.lists.get(folder);
  }
  async get(path) { return (await this.list(folderOf(path))).get(baseName(path)) || null; }
}
/* De esas rutas, las que se pueden escribir en la carpeta sin pisar nada. Aquí sí decide el sistema qué nombres son iguales. */
async function absent(root, paths) {
  await root.keys().next(); // si falta la carpeta entera, falla aquí
  const dirs = new Map([['', root]]);
  const folder = async (path) => {
    if (!dirs.has(path)) {
      const up = await folder(folderOf(path.slice(0, -1)));
      dirs.set(path, up && await up.getDirectoryHandle(baseName(path.slice(0, -1))).catch((e) => { if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') return null; throw e; }));
    }
    return dirs.get(path);
  };
  const out = [];
  for (const path of paths) { const dir = await folder(folderOf(path)); if (!dir || !(await hasFile(dir, baseName(path)))) out.push(path); }
  return out;
}
const sameBytes = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/* Escribe un .enc y lo vuelve a leer con `check`. Hasta que no está entero no sustituye al que hubiera. */
async function writeAt(root, path, write, check) {
  const { dir, name } = await placeOf(root, path, true);
  const existed = await hasFile(dir, name);
  const sink = new FileSink(await dir.getFileHandle(name, { create: true }));
  try {
    await write(sink);
    const file = await sink.finish();
    await check(file);
    return file;
  } catch (e) {
    await sink.abort();
    if (!existed) await dir.removeEntry(name).catch(() => {});
    throw e;
  }
}
const writeEnc = (motor, root, path, entries, locks, onProgress) => writeAt(root, path,
  (sink) => motor.call('create', { entries, locks, suite: 1, created: Date.now() }, { chunk: (c) => sink.write(c), progress: onProgress }),
  (source) => motor.call('check', { source }));

/* Varios a la vez: en cada fichero el navegador pasa un rato esperando a que el sistema lo dé por guardado. */
async function inLanes(task, list, work) {
  let next = 0;
  let fatal = null;
  const lane = async () => {
    const motor = task.motor();
    while (next < list.length && !task.cancelled && !fatal) {
      try { await work(motor, list[next++]); } catch (e) { if (e.code !== 'ABORTED') fatal = e; break; }
    }
    motor.close();
  };
  await Promise.all(Array.from({ length: Math.min(LANES, list.length) }, lane));
  if (fatal) throw fatal;
}
/* Cuánto va hecho entre todos. Cada fichero cuenta por lo que ocupa y un poco más, para que muchos pequeños también avancen. */
function meter(show, id, title, list) {
  const total = list.reduce((a, f) => a + f.size + 1, 0);
  const running = new Map();
  let done = 0;
  let count = 0;
  const paint = (f) => {
    let now = done;
    for (const x of running.values()) now += x;
    show.kdf = null;
    show.goal = now / Math.max(1, total);
    show.phase(title, nf(count, 0) + ' de ' + nf(list.length, 0) + ': ' + baseName(f.path));
  };
  show.start(id, 1, total);
  return {
    at(f, part) { running.set(f, part * f.size); paint(f); },
    end(f) { running.delete(f); done += f.size + 1; count++; paint(f); },
  };
}

/* «Viaje/foto.jpg» pasa a ser «Viaje/foto (2026-12-30 23.35).jpg». */
function dated(path, ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const dot = path.lastIndexOf('.');
  const cut = dot > path.lastIndexOf('/') + 1 ? dot : path.length;
  return path.slice(0, cut) + ' (' + d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + '.' + two(d.getMinutes()) + ')' + path.slice(cut);
}

/* Con «.enc» detrás, un nombre muy largo no cabría en el disco. El de verdad va dentro, así que se puede acortar. */
const fitting = (path) => (baseName(path).length > MAX_NAME ? path.slice(0, path.lastIndexOf('/') + 1) + safePart(baseName(path)) : path);

class FolderCopy {
  /* files:  ruta -> { file, size, mtime, seen, inner }. `file` es su .enc. `seen` es otra fecha con la que ya se comprobó que es
   *         igual. `inner` es la ruta que lleva escrita dentro el .enc, si el fichero ha cambiado de sitio desde que se cifró
   * old:    versiones anteriores, [{ path, file, size, mtime, until, inner }]. `until`: cuándo dejó de ser la última
   * before: las cerraduras de antes, mientras se está cambiando la clave
   *         `made` es cuándo se cifró, si al hacerlo se ha vuelto a usar el nombre de un .enc: distingue uno de otro aunque coincidan el
   *         tamaño y la fecha
   * lapsed: de los que se ha perdido la última versión y queda una anterior, ruta -> fecha de la perdida
   * there:  los .enc que había en la carpeta la última vez que se miró
   * unread: los originales que no se pudieron copiar la última vez
   * full:   la última vez que se copió todo
   * differ: los que, comparados con el original, no son iguales aunque tengan su tamaño y su fecha
   * late:   en lo guardado en un dispositivo, los que son de una versión anterior
   * more:   cuántos más había sin leer, si eran demasiados para apuntarlos todos
   * held:   no se escribe en ella hasta que la persona diga qué hacer. `why`, si ha pasado con la copia ya abierta: { what, was, last } */
  constructor(o) { Object.assign(this, { files: new Map(), old: [], locks: [], before: [], unread: [], more: 0, lapsed: new Map(), differ: new Set(), late: new Set(), hidden: true, updated: 0, full: 0, partial: false, held: false, why: null, source: null }, o); }
  get size() { let n = 0; for (const f of this.files.values()) n += f.size; return n; }
  get masters() { return [...this.locks, ...this.before]; }
  get missing() { return this.there ? [...this.files].filter(([, f]) => !this.there.has(f.file)).map(([path]) => path) : []; } // están en la lista, pero no su .enc

  get unreadCount() { return this.unread.length + this.more; }
  get issues() { return !!(this.unreadCount || this.lapsed.size || this.missing.length); }
  /* ¿Ese nombre es de un fichero de la persona? Antes de la 2.7.1 podía llamarse así uno, con los nombres a la vista. */
  claims(name) { return [...this.files.values(), ...this.old].some((f) => plain(f.file) === plain(name)); }

  /* Las cosas que escriben en la copia, de una en una: ni dos a la vez aquí, ni otra en otra pestaña. */
  alone(work, onlyReads) {
    if (this.held && !onlyReads) return Promise.reject(new C.CipherError('HELD'));
    const locked = () => (navigator.locks
      ? navigator.locks.request('cipher-copia-' + C.hex(this.id), { ifAvailable: true }, (lock) => { if (!lock) throw new C.CipherError('BUSY'); return work(); })
      : work());
    const r = (this.turn || Promise.resolve()).then(locked);
    this.turn = r.catch(() => {});
    return r;
  }

  // ---- el índice
  indexEntry() {
    const locks = (list) => list.map((l) => ({ kdf: Object.assign({}, l.kdf, { salt: C.hex(l.kdf.salt) }), master: C.hex(l.master), recovery: !!l.recovery }));
    const data = {
      v: [...this.files.values(), ...this.old].some((f) => f.inner) ? 2 : 1, // antes de la 2.5 no se entendía `inner`
      id: C.hex(this.id), name: this.name, hidden: this.hidden, updated: this.updated,
      locks: locks(this.locks), // lo que sale de la clave, para poder añadir ficheros que se abran también con el código de recuperación
      before: this.before.length ? locks(this.before) : undefined,
      files: [...this.files].map(([path, f]) => [path, f.file, f.size, f.mtime, ...(f.inner ? [f.seen || 0, f.inner] : f.seen ? [f.seen] : [])]),
      old: this.old.length ? this.old.map((f) => [f.path, f.file, f.size, f.mtime, f.until, ...(f.inner ? [f.inner] : [])]) : undefined,
      unread: this.unread.length ? this.unread.slice(0, MANY) : undefined,
      more: this.more + Math.max(0, this.unread.length - MANY) || undefined,
      lapsed: this.lapsed.size ? [...this.lapsed] : undefined,
      made: ((list) => (list.length ? list : undefined))([...this.files].filter(([, f]) => f.made).map(([path, f]) => [path, f.made])),
      full: this.full || undefined,
      late: this.late.size ? [...this.late] : undefined,
    };
    return { kind: 'backup', data: te.encode(JSON.stringify(data)) };
  }
  async saveIndex(motor) {
    if (this.closed) throw new C.CipherError('ABORTED'); // las cerraduras ya están borradas
    this.stamp = stampOf(await writeEnc(motor, this.dest, INDEX, [this.indexEntry()], this.locks));
  }
  /* Guarda aparte el índice que hay, antes de cambiarlo. Si no se puede, no pasa nada: es una comodidad. */
  async keepIndex() {
    if (!this.files.size || this.claims(LAST_INDEX)) return true;
    try {
      const file = await fileAt(this.dest, INDEX);
      if (stampOf(file) === this.stamp) await writeAt(this.dest, LAST_INDEX, (sink) => sink.write(file), (made) => { if (made.size !== file.size) throw new C.CipherError('DAMAGED'); });
      return true;
    } catch (e) { return false; } // se queda el que hubiera
  }
  async dropLast() { if (!this.claims(LAST_INDEX)) await eraseAt(this.dest, LAST_INDEX); }
  static parse(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { throw new C.CipherError('DAMAGED'); }
    if (d.v !== 1 && d.v !== 2) throw new C.CipherError('VERSION');
    const locks = (list) => (list || []).map((l) => ({ type: 'password', kdf: Object.assign({}, l.kdf, { salt: C.unhex(l.kdf.salt) }), master: C.unhex(l.master), recovery: l.recovery }));
    const made = new Map(d.made);
    return new FolderCopy({
      id: C.unhex(d.id), name: d.name, hidden: d.hidden, updated: d.updated, locks: locks(d.locks), before: locks(d.before),
      files: new Map(d.files.map(([path, file, size, mtime, seen, inner]) => [path, { file, size, mtime, seen: seen || undefined, inner, made: made.get(path) }])),
      old: (d.old || []).map(([path, file, size, mtime, until, inner]) => ({ path, file, size, mtime, until, inner })),
      unread: d.unread || [], more: d.more || 0, lapsed: new Map(d.lapsed), full: d.full || 0, late: new Set(d.late),
    });
  }
  static async fromIndex(motor, p, file) {
    const i = p.entries.findIndex((e) => e.kind === 'backup');
    if (i < 0) throw new C.CipherError('DAMAGED');
    const copy = FolderCopy.parse(await (await entryBlob(motor, p.sid, i)).text());
    copy.stamp = stampOf(file);
    return copy;
  }

  /* Abre una copia que ya existe. Si el índice falta o está dañado, lo rehace. */
  static async load(dest, key, task) {
    const motor = task.motor();
    const caches = [new Map(), new Map()];
    let data = false; // el que tiene el nombre del índice anterior es en realidad un fichero de la persona
    const open = async (file) => openForgiving(motor, { file, info: await C.inspect(file) }, { key }, caches, task);
    try {
      for (const name of [INDEX, LAST_INDEX]) if (await hasFile(dest, name)) {
        try {
          const file = await fileAt(dest, name);
          const copy = await FolderCopy.fromIndex(motor, await open(file), file);
          copy.dest = dest;
          copy.there = await copy.names();
          if (name === LAST_INDEX) { // manda lo que lleva dentro cada .enc. De este índice se saca dónde estaba lo que se había movido, y lo que falta
            const { files, old } = copy;
            copy.hints = new Map([...old.map((f) => [f.path, f]), ...files].map(([path, f]) => [f.file, { path, was: [f.inner || path, f.size, f.mtime].join('|') }]));
            Object.assign(copy, { files: new Map(), old: [] });
            await copy.adopt(motor, copy.there, task);
            for (const [path, f] of files) if (!copy.files.has(path) && !copy.there.has(f.file)) copy.files.set(path, f);
            copy.rebuilt = 'anterior';
            copy.stamp = ''; // el bueno no se ha leído
          }
          return copy;
        } catch (e) {
          if (name === LAST_INDEX && BROKEN.includes(e.code)) data = true;
          if (!BROKEN.includes(e.code) && !(name === LAST_INDEX && /^BAD_KEY/.test(e.code))) throw e;
        }
      }
      const copy = new FolderCopy({ id: C.random(16), name: dest.name.replace(/^Copia de /, ''), dest, hidden: true, data });
      const names = copy.there = await copy.names();
      let wrong = null;
      for (const name of names) {
        if (name === INDEX) continue;
        try {
          const file = await fileAt(dest, name);
          const p = await open(file);
          copy.locks = [Object.assign({ type: 'password', recovery: p.openedWith === 'recovery' }, p.lock)];
          copy.partial = (await C.inspect(file)).recovery;
          break;
        } catch (e) { if (['ABORTED', 'MEMORY'].includes(e.code)) throw e; if (/^BAD_KEY/.test(e.code)) { wrong = e; break; } }
      }
      if (!copy.locks.length) throw wrong || new C.CipherError('NOT_COPY');
      await copy.adopt(motor, names, task);
      copy.hidden = ![...copy.files].some(([path, f]) => f.file === path + '.enc');
      copy.rebuilt = 'ficheros';
      return copy;
    } finally { motor.close(); for (const c of caches) for (const m of c.values()) C.wipe(m); }
  }
  /* Con la copia ya abierta, la carpeta ha dejado de estar como se conocía. Lo más normal es que la nube esté a medias: no se escribe. */
  hold(why) {
    this.held = true;
    this.why = why;
    throw new C.CipherError('HELD');
  }
  /* Vuelve a leer el índice si alguien lo ha cambiado: otra pestaña, u otro ordenador con la misma carpeta en la nube. Si falta o es más
   * antiguo que el que ya se conocía, no sigue, salvo que se acepte. */
  async refresh(motor, accept) {
    let file;
    try { file = await fileAt(this.dest, INDEX); } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
      if (this.stamp && !accept) this.hold({ what: 'falta', last: this.updated });
      this.stamp = '';
      return;
    }
    if (stampOf(file) === this.stamp) return;
    try {
      const p = await motor.call('open', { source: file, creds: { masters: this.masters } });
      const now = await FolderCopy.fromIndex(motor, p, file);
      await motor.call('close', { sid: p.sid });
      if (now.updated < this.updated && !accept) {
        const was = now.updated;
        now.wipe();
        this.hold({ what: 'antigua', was, last: this.updated });
      }
      for (const k of ['id', 'name', 'hidden', 'updated', 'locks', 'before', 'files', 'old', 'unread', 'more', 'lapsed', 'full', 'stamp']) this[k] = now[k];
      this.there = await this.names();
    } catch (e) {
      if (e.code === 'BAD_KEY') throw new C.CipherError('KEY_CHANGED');
      if (!BROKEN.includes(e.code)) throw e; // si está roto, vale lo que ya se sabía
    }
  }

  // ---- los ficheros de la copia
  async names() { // todos los .enc que hay. De paso, apunta lo que dejó a medias un corte
    const s = new Set();
    const own = new Set([...this.files.values(), ...this.old].map((f) => f.file));
    this.scraps = [];
    const look = async (dir, path) => {
      for await (const h of dir.values()) {
        if (h.kind === 'directory') await look(h, path + h.name + '/');
        else if (plain(path + h.name) === plain(LAST_INDEX) && !own.has(path + h.name) && !this.data) continue;
        else if (/\.enc$/i.test(h.name)) s.add(path + h.name);
        else if (/\.enc\.crswap$/i.test(h.name)) this.scraps.push(path + h.name);
      }
    };
    await look(this.dest, '');
    return s;
  }
  /* Antes de la 2.7.1, un fichero podía ocupar el sitio del índice anterior. Se cambia de nombre. Y si la 2.7.0 ya había escrito
   * encima, se da por perdido, para volver a cifrarlo o avisar. */
  async makeRoom(motor, names) {
    this.data = false;
    for (const f of [...this.files.values(), ...this.old]) {
      if (plain(f.file) !== plain(LAST_INDEX)) continue;
      let good = false;
      if (names.has(f.file)) try {
        const p = await motor.call('open', { source: await fileAt(this.dest, f.file), creds: { masters: this.masters } });
        good = !p.entries.some((e) => e.kind);
        await motor.call('close', { sid: p.sid });
      } catch (e) { if (!BROKEN.includes(e.code)) throw e; }
      if (good) await this.shift(f, LAST_INDEX, names); else { names.delete(f.file); f.file = this.free(LAST_INDEX); }
    }
  }
  /* Un nombre para un .enc que no pise nada, ni sea el de un índice, tampoco donde «Foto» y «foto» son lo mismo. */
  free(name) {
    let out = name;
    for (let i = 2; this.taken.has(plain(out)) || RESERVED.has(plain(out)); i++) out = name.slice(0, -4) + ' (' + i + ').enc';
    this.taken.add(plain(out));
    return out;
  }
  newName(path) {
    return this.free(this.hidden ? Array.from(C.random(16), (x) => '0123456789abcdefghjkmnpqrstvwxyz'[x & 31]).join('') + '.enc' : fitting(path) + '.enc');
  }
  /* Cambia de sitio un .enc de los que se ven con su nombre. Devuelve cómo se llama ahora. */
  async shift(f, name, names) {
    const was = f.file;
    const to = this.free(name);
    try {
      const from = await placeOf(this.dest, was, false);
      const handle = await from.dir.getFileHandle(from.name);
      const place = await placeOf(this.dest, to, true);
      try { await handle.move(place.dir, place.name); } catch (e) { // un navegador que no sabe moverlo: se copia y se borra el de antes
        const file = await handle.getFile();
        await writeAt(this.dest, to, (sink) => sink.write(file), (made) => { if (made.size !== file.size) throw new C.CipherError('DAMAGED'); });
        try { await from.dir.removeEntry(from.name); } catch (x) { await place.dir.removeEntry(place.name).catch(() => {}); throw x; }
      }
    } catch (e) { this.taken.delete(plain(to)); throw e; }
    f.file = to;
    names.delete(was);
    names.add(to);
    this.taken.delete(plain(was));
  }

  /* Un .enc. Si la copia solo se lee, no hay `dest`, y sale de `kept`, de `given` o de `distant` (85-leer.js). */
  async enc(name) {
    if (this.dest) return fileAt(this.dest, name);
    if (this.kept && this.kept.has(name)) return this.kept.get(name).getFile();
    for (let i = 0; ; i++) try { return await near(await this.far(name)); } catch (e) { if (i || e.code !== 'NO_REACH') throw e; await wait(800); }
  }
  async far(name) { // de fuera del navegador
    if (this.given && this.given.has(name)) return this.given.get(name);
    const h = this.distant && await this.distant.find(name);
    if (!h) throw new C.CipherError('NOT_THERE');
    return h.getFile();
  }
  has(name) { return !!(this.dest || this.distant) || [this.kept, this.given].some((m) => !!m && m.has(name)); }
  get readable() { return !!(this.dest || this.distant || this.kept || this.given); } // algo más que la lista
  /* Abre el .enc de un fichero y comprueba que es el suyo: ni otro cambiado de sitio ni una versión antigua. */
  async open(motor, path, f) {
    const p = await motor.call('open', { source: await this.enc(f.file), creds: { masters: this.masters } });
    const [e] = p.entries;
    if (p.entries.length !== 1 || e.name !== (f.inner || path) || e.size !== f.size || e.mtime !== f.mtime) { await motor.call('close', { sid: p.sid }); throw new C.CipherError('DAMAGED'); }
    return p;
  }
  /* Apunta los .enc de la copia que no están en el índice: los de una copia que se cortó a medias, o los que añadió otro
   * ordenador. Si hay dos de un mismo fichero, el bueno es el que se cifró más tarde, y el otro, una versión anterior. */
  async adopt(motor, names, task) {
    const known = new Set([INDEX, ...[...this.files.values(), ...this.old].map((f) => f.file)]);
    const strays = new Map(); // los que el índice conoce, pero no están donde dice
    const mark = (name, f) => [name, f.size, f.mtime].join('|');
    for (const [path, f] of [...this.files, ...this.old.map((f) => [f.path, f])]) if (!names.has(f.file)) strays.set(mark(f.inner || path, f), f);
    const made = new Map();
    const look = async (name) => {
      const source = await fileAt(this.dest, name);
      if (!source.size && Date.now() - source.lastModified > HOUR) this.scraps.push(name); // un corte antes de escribir nada
      const p = await motor.call('open', { source, creds: { masters: this.masters } });
      await motor.call('close', { sid: p.sid });
      return p;
    };
    let n = 0;
    for (const name of names) {
      if (known.has(name)) continue;
      task.check();
      task.show.phase('Mirando lo que ya hay', plural(++n, 'fichero', 'ficheros'));
      try {
        const p = await look(name);
        const [e] = p.entries;
        if (p.entries.length !== 1 || e.kind) continue;
        const stray = strays.get(mark(e.name, e));
        if (stray) { stray.file = name; strays.delete(mark(e.name, e)); continue; } // le han cambiado el nombre, o se cortó al moverlo
        const hint = this.hints && this.hints.get(name);
        const path = hint && hint.was === mark(e.name, e) ? hint.path : e.name;
        const found = { file: name, size: e.size, mtime: e.mtime, inner: path === e.name ? undefined : e.name };
        const now = this.files.get(path);
        const latest = () => { this.files.set(path, found); made.set(path, p.created); };
        if (!now || !names.has(now.file)) { latest(); continue; }
        if (!made.has(path)) made.set(path, await look(now.file).then((x) => x.created, () => -1)); // -1: no se puede abrir
        const until = made.get(path);
        if (p.created <= until) { this.old.push(Object.assign(found, { path, until })); continue; }
        if (until >= 0) this.old.push(Object.assign({}, now, { path, until: p.created }));
        latest();
      } catch (e) { if (e.code === 'ABORTED') throw e; } // no es de esta copia: se deja donde está
    }
  }
  /* ¿Sirve lo que ya hay en la copia para este fichero? 'igual', 'otro', 'roto' (no se puede abrir) o 'ajeno' (tiene otra clave). */
  async compare(motor, f, now) {
    let p;
    try { p = await motor.call('open', { source: await fileAt(this.dest, now.file), creds: { masters: this.masters } }); } catch (e) {
      if (BROKEN.includes(e.code)) return 'roto';
      if (/^BAD_KEY/.test(e.code)) return 'ajeno';
      throw e;
    }
    try {
      const [e] = p.entries;
      if (p.entries.length !== 1 || e.name !== (now.inner || f.path)) return 'ajeno';
      Object.assign(now, { size: e.size, mtime: e.mtime }); // el índice podía ir un paso por detrás
      if (e.size !== f.size) return 'otro';
      if (e.mtime === f.mtime && !this.differ.has(f.path)) return 'igual';
      if (!(await this.sameContent(motor, p.sid, f))) return 'otro';
      now.seen = f.mtime; // solo cambia la fecha: se recuperó, o se copió a otro ordenador
      return 'igual';
    } finally { if (!motor.closed) await motor.call('close', { sid: p.sid }); }
  }
  async sameContent(motor, sid, f, onProgress) { // entero, byte a byte
    let at = 0;
    const different = new Error();
    try {
      await motor.call('read', { sid, index: 0 }, { progress: onProgress, chunk: async (c) => {
        if (!sameBytes(c, new Uint8Array(await f.file.slice(at, at + c.length).arrayBuffer()))) throw different;
        at += c.length;
      } });
    } catch (e) { if (e === different) return false; throw e; }
    return at === f.size;
  }
  /* Cifra un fichero de la carpeta original. Devuelve false si no hacía falta. */
  async put(motor, f, names, report, onProgress) {
    const now = this.files.get(f.path);
    let file = now && !names.has(now.file) ? now.file : '';
    let keep = null;
    if (now && names.has(now.file)) {
      const state = this.hidden && now.size !== f.size ? 'otro' : await this.compare(motor, f, now);
      if (state === 'igual') return false;
      if (state === 'roto') file = now.file; // no hay nada que conservar
      else {
        // Se aparta, para que ocupe su sitio el nuevo. Si lo que sigue falla, el índice sabe dónde está
        if (!this.hidden && !now.file.startsWith(OLD_FOLDER)) await this.shift(now, OLD_FOLDER + fitting(dated(f.path, now.mtime)) + '.enc', names);
        if (state === 'otro') keep = Object.assign({}, now, { path: f.path });
      }
    }
    const fresh = !file;
    if (fresh) file = this.newName(f.path);
    const made = !this.hidden || !fresh ? Date.now() : undefined;
    try { await writeEnc(motor, this.dest, file, [{ name: f.path, type: f.file.type, mtime: f.mtime, data: f.file }], this.locks, onProgress); } catch (e) {
      if (fresh) this.taken.delete(plain(file)); // para el siguiente intento
      throw e;
    }
    names.add(file);
    this.files.set(f.path, { file, size: f.size, mtime: f.mtime, made });
    this.differ.delete(f.path);
    this.lapsed.delete(f.path);
    if (keep) { this.old.push(Object.assign(keep, { until: Date.now() })); report.kept++; }
    return true;
  }

  /* Lo que hay en la carpeta original, y qué parte no está en la copia. */
  async look(task) {
    const found = [];
    const failed = [];
    const closed = []; // carpetas que no se dejan leer: lo de dentro no se da por borrado
    await walk(this.source, async (path, handle) => {
      task.check();
      const f = { path, handle };
      try { await reread(f); found.push(f); } catch (e) { if (e.name !== 'NotFoundError') failed.push({ path, error: e }); } // si acaba de desaparecer, no está
    }, (path, error) => { failed.push({ path, error }); closed.push(path); });
    const news = found.filter((f) => { const o = this.files.get(f.path); return !o || o.size !== f.size || (o.mtime !== f.mtime && o.seen !== f.mtime); });
    const here = new Set([...found, ...failed].map((f) => f.path));
    const away = [...this.files.keys()].filter((p) => !here.has(p) && !closed.some((c) => p.startsWith(c)));
    return { found, failed, news, away };
  }
  /* Compara enteros los originales con lo que hay de ellos en la copia. Mirar solo el tamaño y la fecha es mucho más rápido, y es
   * lo que se hace al actualizar, pero hay programas que cambian un fichero y le dejan la fecha que tenía. */
  async match(task) {
    task.show.phase('Mirando tu carpeta');
    const { found, failed, news, away } = await this.look(task);
    const fresh = new Set(news.map((f) => f.path));
    const list = found.filter((f) => !fresh.has(f.path));
    const differ = [];
    const m = meter(task.show, this.id, 'Comparando', list);
    await inLanes(task, list, async (motor, f) => {
      let p = null;
      try {
        p = await this.open(motor, f.path, this.files.get(f.path));
        if (!(await this.sameContent(motor, p.sid, f, (d, t) => m.at(f, t ? d / t : 0)))) differ.push(f.path);
      } catch (e) {
        if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
        failed.push({ path: f.path, error: e });
      } finally { if (p && !motor.closed) await motor.call('close', { sid: p.sid }); }
      m.end(f);
    });
    task.check();
    this.differ = new Set(differ);
    return { same: list.filter((f) => !this.differ.has(f.path) && !failed.some((x) => x.path === f.path)).length, differ, news: [...fresh], away, failed };
  }
  /* Lo que ha cambiado de sitio o de nombre en la carpeta original: falta uno, y hay uno nuevo que ocupa lo mismo, tiene su
   * nombre o su fecha y, comparados enteros, llevan lo mismo. Devuelve las rutas nuevas. */
  async follow(task, news, gone, names) {
    const missing = new Map(); // tamaño -> rutas que faltan
    for (const path of gone) { const { size } = this.files.get(path); if (!missing.has(size)) missing.set(size, new Set()); missing.get(size).add(path); }
    const groups = new Map(); // y los nuevos que podrían ser esos
    for (const f of news) if (!this.files.has(f.path) && missing.has(f.size)) { if (!groups.has(f.size)) groups.set(f.size, []); groups.get(f.size).push(f); }
    if (!groups.size) return new Set();
    const moved = new Map(); // de dónde -> adónde
    const m = meter(task.show, this.id, 'Reconociendo lo que has movido', [...groups.values()].flat());
    await inLanes(task, [...groups], async (motor, [size, list]) => {
      const left = missing.get(size);
      for (const f of list) {
        const alike = [];
        for (const path of left) {
          const o = this.files.get(path);
          const like = (baseName(path) === baseName(f.path) ? 2 : 0) + (o.mtime === f.mtime || o.seen === f.mtime ? 1 : 0);
          if (like > (size ? 0 : 1)) alike.push([like, path]); // dos vacíos llevan lo mismo aunque no tengan que ver
        }
        alike.sort((a, b) => b[0] - a[0]);
        for (const [, path] of alike.slice(0, 20)) if (await this.holds(motor, path, f, (d, t) => m.at(f, d / t))) {
          const o = this.files.get(path);
          if (o.mtime !== f.mtime) o.seen = f.mtime;
          left.delete(path);
          moved.set(path, f.path);
          break;
        }
        m.end(f);
      }
    });
    const inner = (f, from, to) => ((f.inner || from) === to ? undefined : f.inner || from); // ha podido volver a donde estaba
    const left = [];
    for (const [from, to] of moved) {
      const f = this.files.get(from);
      f.inner = inner(f, from, to);
      this.files.delete(from);
      this.files.set(to, f);
      const name = fitting(to) + '.enc';
      if (this.hidden || f.file.startsWith(OLD_FOLDER) || plain(name) === plain(f.file)) continue; // si solo cambian las mayúsculas, en Windows es el mismo
      left.push(folderOf(f.file));
      await this.shift(f, name, names).catch(() => {}); // lo tiene cogido otro programa: se queda con el nombre que tenía
    }
    for (const f of this.old) if (moved.has(f.path)) { const to = moved.get(f.path); f.inner = inner(f, f.path, to); f.path = to; }
    await dropEmpty(this.dest, left);
    return new Set(moved.values());
  }
  /* ¿Lleva el .enc de esa ruta lo mismo que este fichero? */
  async holds(motor, path, f, onProgress) {
    let p = null;
    try {
      p = await this.open(motor, path, this.files.get(path));
      return await this.sameContent(motor, p.sid, f, onProgress);
    } catch (e) { if (e.code === 'ABORTED') throw e; return false; } finally { if (p && !motor.closed) await motor.call('close', { sid: p.sid }); }
  }
  /* Pone la copia al día. */
  async update(task) {
    task.show.phase('Mirando qué hay de nuevo');
    const motor = task.motor();
    await this.refresh(motor);
    if (this.before.length) await this.rekey(task); // el cambio de clave se había quedado a medias
    const names = this.there = await this.names();
    this.taken = new Set([INDEX, ...names, ...[...this.files.values()].map((f) => f.file)].map(plain));
    await this.makeRoom(motor, names);
    const kept = await this.keepIndex();
    await this.adopt(motor, names, task);
    const { found, failed, news, away } = await this.look(task);
    this.old = this.old.filter((f) => names.has(f.file));
    const lost = away.filter((p) => !names.has(this.files.get(p).file)); // alguien ha borrado su .enc
    const still = away.filter((p) => names.has(this.files.get(p).file));
    const moved = await this.follow(task, news, still, names);
    const gone = still.filter((p) => this.files.has(p));
    const todo = [...new Set([...news.filter((f) => !moved.has(f.path)), ...found.filter((f) => this.differ.has(f.path)), ...found.filter((f) => !names.has(this.files.get(f.path) ? this.files.get(f.path).file : ''))])];
    for (const p of lost) { // si queda alguna versión anterior, más vale eso
      const [last] = this.old.filter((f) => f.path === p).sort((a, b) => b.until - a.until);
      if (last) { this.lapsed.set(p, this.lapsed.get(p) || this.files.get(p).mtime); this.old.splice(this.old.indexOf(last), 1); this.files.set(p, { file: last.file, size: last.size, mtime: last.mtime, inner: last.inner }); }
    }
    const report = { found: found.length, done: 0, bytes: 0, same: found.length - todo.length - moved.size, moved: moved.size, kept: 0, failed, gone, lost, stopped: false, noLast: !kept };
    const m = meter(task.show, this.id, 'Cifrando', todo);
    let saved = Date.now();
    let saving = null;
    let fatal = null;
    try {
      await inLanes(task, todo, async (lane, f) => {
        for (let i = 0; ; i++) {
          try {
            if (await this.put(lane, f, names, report, (d, t) => m.at(f, d / t))) { report.done++; report.bytes += f.size; } else report.same++;
            break;
          } catch (e) {
            if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
            if (i < 2 && (PASSING.includes(e.name) || e.code === 'READ')) { await wait(500 * 4 ** i); await reread(f).catch(() => {}); continue; }
            failed.push({ path: f.path, error: e });
            break;
          }
        }
        m.end(f);
        if (Date.now() - saved > 20000 && !saving) { // por si se cierra la página a medias
          saving = this.saveIndex(lane).catch(() => {}).finally(() => { saving = null; saved = Date.now(); });
          await saving;
        }
      });
    } catch (e) { fatal = e; }
    report.stopped = task.cancelled;
    if (!task.cancelled && !fatal) {
      this.updated = Date.now();
      this.unread = failed.map((f) => f.path);
      this.more = 0;
      if (!this.issues) this.full = this.updated;
    }
    task.show.phase('Guardando el índice');
    const last = task.cancelled ? new Motor(true) : motor; // el otro se cerró al cancelar
    try { await this.saveIndex(last); } catch (e) { if (!fatal) throw e; } finally { last.close(); }
    if (fatal) throw fatal;
    for (const s of this.scraps) { // restos de un corte. Con un margen, por si otro ordenador estuviera escribiendo
      const file = await fileAt(this.dest, s).catch(() => null);
      if (file && Date.now() - file.lastModified > HOUR) await eraseAt(this.dest, s).catch(() => {});
    }
    return report;
  }

  /* Quita ficheros de la copia, con sus versiones anteriores. */
  remove(paths) {
    const out = new Set(paths);
    return this.erase(() => {
      const list = [...[...out].map((p) => this.files.get(p)).filter(Boolean), ...this.old.filter((f) => out.has(f.path))];
      for (const p of out) { this.files.delete(p); this.lapsed.delete(p); }
      this.old = this.old.filter((f) => !out.has(f.path));
      return list;
    });
  }
  /* Quita las versiones anteriores que dejaron de ser la última antes de una fecha. */
  prune(limit) {
    return this.erase(() => {
      const list = this.old.filter((f) => f.until < limit);
      this.old = this.old.filter((f) => f.until >= limit);
      return list;
    });
  }
  /* `take` los saca del índice, que puede haber cambiado desde otra pestaña. Primero se guarda sin ellos y después se borran:
   * si se corta, reaparecen, pero no se echa en falta nada. */
  async erase(take) {
    const motor = new Motor(true);
    let list = [];
    try {
      await this.refresh(motor);
      const was = { files: new Map(this.files), old: this.old };
      list = take();
      try { await this.saveIndex(motor); } catch (e) { Object.assign(this, was); throw e; }
      await this.dropLast().catch(() => {}); // ahí seguirían apuntados
    } finally { motor.close(); }
    for (const f of list) await eraseAt(this.dest, f.file);
    if (!this.hidden) await dropEmpty(this.dest, list.map((f) => folderOf(f.file)));
  }

  /* Cambiar la clave de la copia son dos pasos. Primero, el índice: desde ese momento se abre con la nueva, y guarda lo
   * necesario para abrir los que falten por cambiar, por si se corta a medias. */
  async changeLocks(task, locks) {
    const motor = task.motor();
    await this.refresh(motor);
    const was = { locks: this.locks, before: this.before };
    Object.assign(this, { locks, before: this.masters });
    try { await this.saveIndex(motor); } catch (e) { Object.assign(this, was); throw e; }
    await this.dropLast(); // se abre con la clave de antes
    motor.close();
  }
  /* Después, cada .enc. El contenido no se vuelve a cifrar: se le pone otra cabecera. */
  async rekey(task) {
    const salt = C.hex(this.locks[0].kdf.salt);
    const list = [...[...this.files].map(([path, f]) => Object.assign({ path }, f)), ...this.old];
    const m = meter(task.show, this.id, 'Cambiando la clave', list);
    const failed = [];
    let again = false;
    await inLanes(task, list, async (motor, f) => {
      for (let i = 0; ; i++) {
        try {
          const file = await fileAt(this.dest, f.file);
          if ((await C.inspect(file)).kdfs.some((k) => C.hex(k.salt) === salt)) break; // ya estaba cambiado
          const p = await motor.call('open', { source: file, creds: { masters: this.before } });
          const { header, replaces } = await motor.call('rekey', { sid: p.sid, locks: this.locks });
          await motor.call('close', { sid: p.sid });
          await writeAt(this.dest, f.file, async (sink) => { await sink.write(header); await sink.write(file.slice(replaces)); }, async (made) => {
            const o = await motor.call('open', { source: made, creds: { masters: [this.locks[0]] } });
            await motor.call('verify', { sid: o.sid }, { progress: (d, t) => m.at(f, d / t) });
            await motor.call('close', { sid: o.sid });
          });
          break;
        } catch (e) {
          if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
          const passing = PASSING.includes(e.name) || e.code === 'READ';
          if (i < 2 && passing) { await wait(500 * 4 ** i); continue; }
          if (passing) again = true;
          failed.push({ path: f.path, error: e });
          break;
        }
      }
      m.end(f);
    });
    task.check();
    if (!again) { for (const l of this.before) C.wipe(l.master); this.before = []; }
    this.partial = false;
    const motor = task.motor();
    await this.saveIndex(motor);
    motor.close();
    return failed;
  }

  /* Recorre la copia: con carpeta, recupera en ella lo que se pida; sin ella, comprueba que todo se abre, también las
   * versiones anteriores. Devuelve lo que ha fallado. */
  async all(task, folder, paths) {
    const list = [...(paths || [...this.files.keys()]).map((path) => Object.assign({ path }, this.files.get(path))), ...(folder ? [] : this.old)];
    const names = uniqueNames(list.map((f) => safePath(f.path)));
    list.forEach((f, i) => { f.as = names[i]; });
    const m = meter(task.show, this.id, folder ? 'Recuperando' : 'Comprobando', list);
    const failed = [];
    await inLanes(task, list, async (motor, f) => {
      const tick = (d, t) => m.at(f, t ? d / t : 0);
      try {
        const p = await this.open(motor, f.path, f);
        try {
          if (folder) for (const x of await saveMany(motor, [{ sid: p.sid, index: 0, name: f.as, size: f.size, mtime: f.mtime }], folder, '', tick)) failed.push({ path: f.path, error: x.error });
          else await motor.call('verify', { sid: p.sid }, { progress: tick });
        } finally { if (!motor.closed) await motor.call('close', { sid: p.sid }); }
      } catch (e) {
        if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
        failed.push({ path: f.path, error: e });
      }
      m.end(f);
    });
    task.check();
    return failed;
  }
  wipe() { for (const l of this.masters) C.wipe(l.master); this.files.clear(); this.old = []; this.closed = true; }
}
const stampOf = (file) => file.lastModified + ':' + file.size;
async function reread(f) { f.file = await f.handle.getFile(); f.size = f.file.size; f.mtime = f.file.lastModified; }

/* ---------- Las copias que recuerda este navegador ----------
 * Solo el acceso a las dos carpetas y la fecha. La clave no se guarda nunca. Abierto desde el disco no se recuerda nada:
 * ahí todas las páginas comparten el almacenamiento, y otra cualquiera podría usar ese acceso para leer los originales. */
const canRemember = location.protocol !== 'file:';
function copiesDB(mode, work) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('cipher', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('copias', { keyPath: 'id' });
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      try {
        const t = r.result.transaction('copias', mode);
        const q = work(t.objectStore('copias'));
        t.oncomplete = () => { r.result.close(); resolve(q.result); };
        t.onerror = t.onabort = () => { r.result.close(); reject(t.error); };
      } catch (e) { r.result.close(); reject(e); }
    };
  });
}
const rememberedCopies = async () => (canRemember ? copiesDB('readonly', (s) => s.getAll()).catch(() => []) : []);
const forgetCopy = (id) => copiesDB('readwrite', (s) => s.delete(id)).catch(() => {});
async function rememberCopy(c, watch) {
  if (!canRemember || c.held) return;
  const id = C.hex(c.id);
  try {
    for (const r of await rememberedCopies()) if (r.id !== id && await r.dest.isSameEntry(c.dest)) await forgetCopy(r.id); // la misma, con el índice rehecho
    await copiesDB('readwrite', (s) => s.put({ id, name: c.name, source: c.source, dest: c.dest, updated: c.updated, watch: !!watch, issues: !!c.issues }));
  } catch (e) { /* sin almacenamiento: habrá que elegir las carpetas cada vez */ }
}
if (!canRemember) try { indexedDB.deleteDatabase('cipher'); } catch (e) { /* no hay */ } // lo que recordaba la 2.1
async function allow(handle, mode) {
  if (!handle.queryPermission || await handle.queryPermission({ mode }) === 'granted') return true;
  return await handle.requestPermission({ mode }) === 'granted';
}
