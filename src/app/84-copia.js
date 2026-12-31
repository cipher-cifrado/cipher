/* ---------- Copias cifradas de una carpeta ----------
 * Cada fichero va en su propio .enc, de los normales: se puede abrir suelto, con la misma clave, en cualquier sitio.
 * Al lado, «indice.enc» recuerda qué hay en cada uno, cuánto ocupaba y de cuándo era, para cifrar la próxima vez
 * solo lo que haya cambiado. El índice es una comodidad: si se pierde, se rehace abriendo los demás.
 *
 * De la copia no desaparece nada sin pedirlo. Lo que se borra de la carpeta original se conserva, y si un fichero
 * cambia, o llega otro que se llama igual, el .enc que había se guarda como versión anterior. */
const INDEX = 'indice.enc';
const OLD_FOLDER = 'Versiones anteriores/'; // con los nombres a la vista. Si van ocultos, se quedan donde estaban
// Restos del sistema, de programas abiertos y de descargas a medias
const JUNK = /^(desktop\.ini|thumbs\.db|\.ds_store|~\$.*|\.~lock\..*#|.*\.(crswap|crdownload|opdownload)|\$recycle\.bin|system volume information|\.(trashes|fseventsd|spotlight-v100|temporaryitems)|\.tmp\.drive(down|up)load)$/i;
const LANES = 6; // ficheros a la vez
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
  /* files:  ruta -> { file, size, mtime, seen }. `file` es su .enc. `seen` es otra fecha con la que ya se comprobó que es igual
   * old:    versiones anteriores, [{ path, file, size, mtime, until }]. `until`: cuándo dejó de ser la última
   * before: las cerraduras de antes, mientras se está cambiando la clave
   * there:  los .enc que había en la carpeta la última vez que se miró */
  constructor(o) { Object.assign(this, { files: new Map(), old: [], locks: [], before: [], hidden: true, updated: 0, partial: false, source: null }, o); }
  get size() { let n = 0; for (const f of this.files.values()) n += f.size; return n; }
  get masters() { return [...this.locks, ...this.before]; }

  /* Las cosas que escriben en la copia, de una en una: ni dos a la vez aquí, ni otra en otra pestaña. */
  alone(work) {
    const locked = () => (navigator.locks
      ? navigator.locks.request('cipher-copia-' + C.hex(this.id), { ifAvailable: true }, (lock) => { if (!lock) throw new C.CipherError('BUSY'); return work(); })
      : work());
    const r = (this.turn || Promise.resolve()).then(locked);
    this.turn = r.catch(() => {});
    return r;
  }

  // ---- el índice
  async saveIndex(motor) {
    if (this.closed) throw new C.CipherError('ABORTED'); // las cerraduras ya están borradas
    const locks = (list) => list.map((l) => ({ kdf: Object.assign({}, l.kdf, { salt: C.hex(l.kdf.salt) }), master: C.hex(l.master), recovery: !!l.recovery }));
    const data = {
      v: 1, id: C.hex(this.id), name: this.name, hidden: this.hidden, updated: this.updated,
      locks: locks(this.locks), // lo que sale de la clave, para poder añadir ficheros que se abran también con el código de recuperación
      before: this.before.length ? locks(this.before) : undefined,
      files: [...this.files].map(([path, f]) => [path, f.file, f.size, f.mtime, ...(f.seen ? [f.seen] : [])]),
      old: this.old.length ? this.old.map((f) => [f.path, f.file, f.size, f.mtime, f.until]) : undefined,
    };
    this.stamp = stampOf(await writeEnc(motor, this.dest, INDEX, [{ kind: 'backup', data: te.encode(JSON.stringify(data)) }], this.locks));
  }
  static parse(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { throw new C.CipherError('DAMAGED'); }
    if (d.v !== 1) throw new C.CipherError('VERSION');
    const locks = (list) => (list || []).map((l) => ({ type: 'password', kdf: Object.assign({}, l.kdf, { salt: C.unhex(l.kdf.salt) }), master: C.unhex(l.master), recovery: l.recovery }));
    return new FolderCopy({
      id: C.unhex(d.id), name: d.name, hidden: d.hidden, updated: d.updated, locks: locks(d.locks), before: locks(d.before),
      files: new Map(d.files.map(([path, file, size, mtime, seen]) => [path, { file, size, mtime, seen }])),
      old: (d.old || []).map(([path, file, size, mtime, until]) => ({ path, file, size, mtime, until })),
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
    const open = async (file) => openForgiving(motor, { file, info: await C.inspect(file) }, { key }, caches, task);
    try {
      if (await hasFile(dest, INDEX)) {
        try {
          const file = await fileAt(dest, INDEX);
          const copy = await FolderCopy.fromIndex(motor, await open(file), file);
          copy.dest = dest;
          return copy;
        } catch (e) { if (!BROKEN.includes(e.code)) throw e; }
      }
      const copy = new FolderCopy({ id: C.random(16), name: dest.name.replace(/^Copia de /, ''), dest, hidden: true });
      const names = await copy.names();
      names.delete(INDEX);
      let wrong = null;
      for (const name of names) {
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
      copy.rebuilt = true;
      return copy;
    } finally { motor.close(); for (const c of caches) for (const m of c.values()) C.wipe(m); }
  }
  /* Vuelve a leer el índice si alguien lo ha cambiado: otra pestaña, u otro ordenador con la misma carpeta en la nube. */
  async refresh(motor) {
    let file;
    try { file = await fileAt(this.dest, INDEX); } catch (e) { if (e.name === 'NotFoundError') return; throw e; }
    if (stampOf(file) === this.stamp) return;
    try {
      const p = await motor.call('open', { source: file, creds: { masters: this.masters } });
      const { id, name, hidden, updated, locks, before, files, old, stamp } = await FolderCopy.fromIndex(motor, p, file);
      await motor.call('close', { sid: p.sid });
      Object.assign(this, { id, name, hidden, updated, locks, before, files, old, stamp });
    } catch (e) {
      if (e.code === 'BAD_KEY') throw new C.CipherError('KEY_CHANGED');
      if (!BROKEN.includes(e.code)) throw e; // si está roto, vale lo que ya se sabía
    }
  }

  // ---- los ficheros de la copia
  async names() { // todos los .enc que hay. De paso, apunta lo que dejó a medias un corte
    const s = new Set();
    this.scraps = [];
    const look = async (dir, path) => {
      for await (const h of dir.values()) {
        if (h.kind === 'directory') await look(h, path + h.name + '/');
        else if (/\.enc$/i.test(h.name)) s.add(path + h.name);
        else if (/\.enc\.crswap$/i.test(h.name)) this.scraps.push(path + h.name);
      }
    };
    await look(this.dest, '');
    return s;
  }
  /* Un nombre para un .enc que no pise nada, tampoco donde «Foto» y «foto» son lo mismo. */
  free(name) {
    let out = name;
    for (let i = 2; this.taken.has(plain(out)); i++) out = name.slice(0, -4) + ' (' + i + ').enc';
    this.taken.add(plain(out));
    return out;
  }
  newName(path) {
    return this.free(this.hidden ? Array.from(C.random(16), (x) => '0123456789abcdefghjkmnpqrstvwxyz'[x & 31]).join('') + '.enc' : fitting(path) + '.enc');
  }
  /* Aparta un .enc que se ve con su nombre, para que ocupe su sitio el nuevo. Devuelve cómo se llama ahora. */
  async setAside(path, f) {
    const to = this.free(OLD_FOLDER + fitting(dated(path, f.mtime)) + '.enc');
    const from = await placeOf(this.dest, f.file, false);
    const handle = await from.dir.getFileHandle(from.name);
    const { dir, name } = await placeOf(this.dest, to, true);
    try { await handle.move(dir, name); } catch (e) { // un navegador que no sabe moverlo: se copia, y el de antes lo sustituirá el nuevo
      const file = await handle.getFile();
      await writeAt(this.dest, to, (sink) => sink.write(file), (made) => { if (made.size !== file.size) throw new C.CipherError('DAMAGED'); });
    }
    return to;
  }

  /* Abre el .enc de un fichero y comprueba que es el suyo: ni otro cambiado de sitio ni una versión antigua. */
  /* Un .enc. Sin la carpeta (en el móvil) solo están los que se han elegido: `given`, .enc -> File */
  async enc(name) {
    if (this.dest) return fileAt(this.dest, name);
    if (!this.given || !this.given.has(name)) throw new DOMException('', 'NotFoundError');
    return this.given.get(name);
  }
  async open(motor, path, f) {
    const p = await motor.call('open', { source: await this.enc(f.file), creds: { masters: this.masters } });
    const [e] = p.entries;
    if (p.entries.length !== 1 || e.name !== path || e.size !== f.size || e.mtime !== f.mtime) { await motor.call('close', { sid: p.sid }); throw new C.CipherError('DAMAGED'); }
    return p;
  }
  /* Apunta los .enc de la copia que no están en el índice: los de una copia que se cortó a medias, o los que añadió otro
   * ordenador. Si hay dos de un mismo fichero, el bueno es el que se cifró más tarde, y el otro, una versión anterior. */
  async adopt(motor, names, task) {
    const known = new Set([INDEX, ...[...this.files.values(), ...this.old].map((f) => f.file)]);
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
        const found = { file: name, size: e.size, mtime: e.mtime };
        const now = this.files.get(e.name);
        const latest = () => { this.files.set(e.name, found); made.set(e.name, p.created); };
        if (!now || !names.has(now.file)) { latest(); continue; }
        if (!made.has(e.name)) made.set(e.name, await look(now.file).then((x) => x.created, () => -1)); // -1: no se puede abrir
        const until = made.get(e.name);
        if (p.created <= until) { this.old.push(Object.assign(found, { path: e.name, until })); continue; }
        if (until >= 0) this.old.push(Object.assign({}, now, { path: e.name, until: p.created }));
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
      if (p.entries.length !== 1 || e.name !== f.path) return 'ajeno';
      Object.assign(now, { size: e.size, mtime: e.mtime }); // el índice podía ir un paso por detrás
      if (e.size !== f.size) return 'otro';
      if (e.mtime === f.mtime) return 'igual';
      let at = 0;
      const different = new Error();
      try {
        await motor.call('read', { sid: p.sid, index: 0 }, { chunk: async (c) => {
          const mine = new Uint8Array(await f.file.slice(at, at + c.length).arrayBuffer());
          if (mine.length !== c.length || mine.some((x, i) => x !== c[i])) throw different;
          at += c.length;
        } });
      } catch (x) { if (x === different) return 'otro'; throw x; }
      now.seen = f.mtime; // solo cambia la fecha: se recuperó, o se copió a otro ordenador
      return 'igual';
    } finally { if (!motor.closed) await motor.call('close', { sid: p.sid }); }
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
        if (!this.hidden && !now.file.startsWith(OLD_FOLDER)) {
          const was = now.file;
          now.file = await this.setAside(f.path, now); // si lo que sigue falla, el índice sabe dónde está
          names.delete(was);
          names.add(now.file);
          this.taken.delete(plain(was));
        }
        if (state === 'otro') keep = Object.assign({}, now, { path: f.path });
      }
    }
    const fresh = !file;
    if (fresh) file = this.newName(f.path);
    try { await writeEnc(motor, this.dest, file, [{ name: f.path, type: f.file.type, mtime: f.mtime, data: f.file }], this.locks, onProgress); } catch (e) {
      if (fresh) this.taken.delete(plain(file)); // para el siguiente intento
      throw e;
    }
    names.add(file);
    this.files.set(f.path, { file, size: f.size, mtime: f.mtime });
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
  /* Pone la copia al día. */
  async update(task) {
    task.show.phase('Mirando qué hay de nuevo');
    const motor = task.motor();
    await this.refresh(motor);
    if (this.before.length) await this.rekey(task); // el cambio de clave se había quedado a medias
    const names = this.there = await this.names();
    this.taken = new Set([INDEX, ...names, ...[...this.files.values()].map((f) => f.file)].map(plain));
    await this.adopt(motor, names, task);
    const { found, failed, news, away } = await this.look(task);
    const todo = [...new Set([...news, ...found.filter((f) => !names.has(this.files.get(f.path) ? this.files.get(f.path).file : ''))])];
    this.old = this.old.filter((f) => names.has(f.file));
    const gone = away.filter((p) => names.has(this.files.get(p).file));
    const lost = away.filter((p) => !names.has(this.files.get(p).file)); // alguien ha borrado su .enc
    for (const p of lost) { // si queda alguna versión anterior, más vale eso
      const [last] = this.old.filter((f) => f.path === p).sort((a, b) => b.until - a.until);
      if (last) { this.old.splice(this.old.indexOf(last), 1); this.files.set(p, { file: last.file, size: last.size, mtime: last.mtime }); }
    }
    const report = { found: found.length, done: 0, bytes: 0, same: found.length - todo.length, kept: 0, failed, gone, lost, stopped: false };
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
    if (!task.cancelled && !fatal) this.updated = Date.now();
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

  /* Quita ficheros de la copia, con sus versiones anteriores. Primero del índice: si se corta, reaparecen, pero no se
   * echa en falta nada. */
  remove(paths) {
    const out = new Set(paths);
    const erase = [...paths.map((p) => this.files.get(p)), ...this.old.filter((f) => out.has(f.path))];
    for (const p of paths) this.files.delete(p);
    this.old = this.old.filter((f) => !out.has(f.path));
    return this.erase(erase);
  }
  /* Quita las versiones anteriores que dejaron de ser la última antes de una fecha. */
  prune(limit) {
    const erase = this.old.filter((f) => f.until < limit);
    this.old = this.old.filter((f) => f.until >= limit);
    return this.erase(erase);
  }
  async erase(list) {
    const motor = new Motor(true);
    try { await this.saveIndex(motor); } finally { motor.close(); }
    for (const f of list) await eraseAt(this.dest, f.file);
  }

  /* Cambiar la clave de la copia son dos pasos. Primero, el índice: desde ese momento se abre con la nueva, y guarda lo
   * necesario para abrir los que falten por cambiar, por si se corta a medias. */
  async changeLocks(task, locks) {
    const motor = task.motor();
    await this.refresh(motor);
    const was = { locks: this.locks, before: this.before };
    Object.assign(this, { locks, before: this.masters });
    try { await this.saveIndex(motor); } catch (e) { Object.assign(this, was); throw e; }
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
      const t = r.result.transaction('copias', mode);
      const q = work(t.objectStore('copias'));
      t.oncomplete = () => { r.result.close(); resolve(q.result); };
      t.onerror = t.onabort = () => { r.result.close(); reject(t.error); };
    };
  });
}
const rememberedCopies = async () => (canRemember ? copiesDB('readonly', (s) => s.getAll()).catch(() => []) : []);
const forgetCopy = (id) => copiesDB('readwrite', (s) => s.delete(id)).catch(() => {});
async function rememberCopy(c, watch) {
  if (!canRemember) return;
  const id = C.hex(c.id);
  try {
    for (const r of await rememberedCopies()) if (r.id !== id && await r.dest.isSameEntry(c.dest)) await forgetCopy(r.id); // la misma, con el índice rehecho
    await copiesDB('readwrite', (s) => s.put({ id, name: c.name, source: c.source, dest: c.dest, updated: c.updated, watch: !!watch }));
  } catch (e) { /* sin almacenamiento: habrá que elegir las carpetas cada vez */ }
}
if (!canRemember) try { indexedDB.deleteDatabase('cipher'); } catch (e) { /* no hay */ } // lo que recordaba la 2.1
async function allow(handle, mode) {
  if (!handle.queryPermission || await handle.queryPermission({ mode }) === 'granted') return true;
  return await handle.requestPermission({ mode }) === 'granted';
}
