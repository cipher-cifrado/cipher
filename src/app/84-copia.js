/* ---------- Copias cifradas de una carpeta ----------
 * Cada fichero va en su propio .enc, de los normales: se puede abrir suelto, con la misma clave, en cualquier sitio.
 * Al lado, «indice.enc» recuerda qué hay en cada uno, cuánto ocupaba y de cuándo era, para cifrar la próxima vez
 * solo lo que haya cambiado. El índice es una comodidad: si se pierde, se rehace abriendo los demás. */
const INDEX = 'indice.enc';
const JUNK = /^(desktop\.ini|thumbs\.db|\.ds_store|~\$.*|.*\.crswap)$/i; // restos del sistema y de programas abiertos
const LANES = 6; // ficheros a la vez
const FATAL = ['QuotaExceededError', 'NotAllowedError', 'SecurityError']; // si pasa con uno, pasará con todos

async function walk(dir, visit, path) {
  for await (const h of dir.values()) {
    if (JUNK.test(h.name)) continue;
    if (h.kind === 'directory') await walk(h, visit, (path || '') + h.name + '/'); else await visit((path || '') + h.name, h);
  }
}
async function placeOf(root, path, create) { // la carpeta en la que está (o va) una ruta
  const parts = path.split('/');
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
  return { dir, name: parts[parts.length - 1] };
}
async function fileAt(root, path) { const { dir, name } = await placeOf(root, path, false); return (await dir.getFileHandle(name)).getFile(); }
async function hasFile(dir, name) { try { await dir.getFileHandle(name); return true; } catch (e) { if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') return false; throw e; } }

/* Escribe un .enc y lo vuelve a abrir. Hasta que no está entero no sustituye al que hubiera. */
async function writeEnc(motor, root, path, entries, locks, onProgress) {
  const { dir, name } = await placeOf(root, path, true);
  const existed = await hasFile(dir, name);
  const sink = new FileSink(await dir.getFileHandle(name, { create: true }));
  try {
    await motor.call('create', { entries, locks, suite: 1, created: Date.now() }, { chunk: (c) => sink.write(c), progress: onProgress });
    await motor.call('check', { source: await sink.finish() });
  } catch (e) {
    await sink.abort();
    if (!existed) await dir.removeEntry(name).catch(() => {});
    throw e;
  }
}

class FolderCopy {
  constructor(o) { Object.assign(this, { files: new Map(), locks: [], hidden: true, updated: 0, partial: false, source: null }, o); } // files: ruta -> { file, size, mtime }
  get size() { let n = 0; for (const f of this.files.values()) n += f.size; return n; }

  newName(path) {
    if (this.hidden) return Array.from(C.random(16), (x) => '0123456789abcdefghjkmnpqrstvwxyz'[x & 31]).join('') + '.enc';
    return (path + '.enc').toLowerCase() === INDEX ? path + ' (2).enc' : path + '.enc';
  }
  async saveIndex(motor) {
    const data = {
      v: 1, id: C.hex(this.id), name: this.name, hidden: this.hidden, updated: this.updated,
      // Lo mismo que sale de la clave, para poder añadir ficheros que se abran también con el código de recuperación
      locks: this.locks.map((l) => ({ kdf: Object.assign({}, l.kdf, { salt: C.hex(l.kdf.salt) }), master: C.hex(l.master), recovery: !!l.recovery })),
      files: [...this.files].map(([path, f]) => [path, f.file, f.size, f.mtime]),
    };
    await writeEnc(motor, this.dest, INDEX, [{ kind: 'backup', data: te.encode(JSON.stringify(data)) }], this.locks);
  }
  static parse(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { throw new C.CipherError('DAMAGED'); }
    if (d.v !== 1) throw new C.CipherError('VERSION');
    return new FolderCopy({
      id: C.unhex(d.id), name: d.name, hidden: d.hidden, updated: d.updated,
      locks: d.locks.map((l) => ({ type: 'password', kdf: Object.assign({}, l.kdf, { salt: C.unhex(l.kdf.salt) }), master: C.unhex(l.master), recovery: l.recovery })),
      files: new Map(d.files.map(([path, file, size, mtime]) => [path, { file, size, mtime }])),
    });
  }

  /* Abre una copia que ya existe. Si el índice falta o está dañado, lo rehace. */
  static async load(dest, key, task) {
    const motor = task.motor();
    const caches = [new Map(), new Map()];
    const open = async (file) => openForgiving(motor, { file, info: await C.inspect(file) }, { key }, caches, task);
    try {
      if (await hasFile(dest, INDEX)) {
        try {
          const p = await open(await fileAt(dest, INDEX));
          const i = p.entries.findIndex((e) => e.kind === 'backup');
          if (i < 0) throw new C.CipherError('DAMAGED');
          const copy = FolderCopy.parse(await (await entryBlob(motor, p.sid, i)).text());
          copy.dest = dest;
          return copy;
        } catch (e) { if (!['DAMAGED', 'TRUNCATED', 'HEADER', 'NOT_CIPHER'].includes(e.code)) throw e; }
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
  async names() { const s = new Set(); await walk(this.dest, (path) => { if (/\.enc$/i.test(path)) s.add(path); }); return s; }

  /* Abre el .enc de un fichero y comprueba que es el suyo: ni otro cambiado de sitio ni una versión antigua. */
  async openFile(motor, path) {
    const f = this.files.get(path);
    const p = await motor.call('open', { source: await fileAt(this.dest, f.file), creds: { masters: this.locks } });
    if (p.entries.length !== 1 || p.entries[0].name !== path || p.entries[0].size !== f.size || p.entries[0].mtime !== f.mtime) { await motor.call('close', { sid: p.sid }); throw new C.CipherError('DAMAGED'); }
    return p;
  }
  /* Apunta los .enc de la copia que no están en el índice: los de una copia que se cortó a medias. */
  async adopt(motor, names, task) {
    const known = new Set([...this.files.values()].map((f) => f.file));
    let n = 0;
    for (const name of names) {
      if (known.has(name) || name === INDEX) continue;
      task.check();
      progress.phase('Mirando lo que ya hay', plural(++n, 'fichero', 'ficheros'));
      try {
        const p = await motor.call('open', { source: await fileAt(this.dest, name), creds: { masters: this.locks } });
        const e = p.entries.length === 1 && p.entries[0];
        if (e && !e.kind && !this.files.has(e.name)) this.files.set(e.name, { file: name, size: e.size, mtime: e.mtime });
        await motor.call('close', { sid: p.sid });
      } catch (e) { if (e.code === 'ABORTED') throw e; } // no es de esta copia: se deja donde está
    }
  }

  /* Pone la copia al día. Nunca borra nada: lo que ya no está en el original se devuelve en `gone`. */
  async update(task) {
    const found = [];
    const failed = [];
    progress.phase('Mirando qué hay de nuevo');
    await walk(this.source, async (path, h) => {
      task.check();
      try { const f = await h.getFile(); found.push({ path, file: f, size: f.size, mtime: f.lastModified }); } catch (e) { failed.push({ path, error: e }); }
    });
    let motor = task.motor();
    const names = await this.names();
    await this.adopt(motor, names, task);
    const todo = found.filter((f) => { const old = this.files.get(f.path); return !old || old.size !== f.size || old.mtime !== f.mtime || !names.has(old.file); });
    const here = new Set([...found, ...failed].map((f) => f.path));
    const report = { done: 0, bytes: 0, same: found.length - todo.length, failed, gone: [...this.files.keys()].filter((p) => !here.has(p)), stopped: false };
    const total = todo.reduce((a, f) => a + f.size, 0);
    progress.start(this.id, 1, total + todo.length);
    // Varios a la vez: en cada fichero el navegador pasa un rato esperando a que el sistema lo dé por guardado.
    const partial = new Map();
    let settled = 0; // lo ya terminado, en bytes y contando algo por fichero para que muchos pequeños también avancen
    let count = 0;
    let next = 0;
    let saved = Date.now();
    let saving = null;
    let fatal = null;
    const paint = (name) => {
      let now = settled;
      for (const x of partial.values()) now += x;
      progress.kdf = null;
      progress.goal = now / Math.max(1, total + todo.length);
      progress.phase('Cifrando', nf(count, 0) + ' de ' + nf(todo.length, 0) + ': ' + baseName(name));
    };
    const lane = async (m) => {
      while (next < todo.length && !task.cancelled && !fatal) {
        const f = todo[next++];
        const old = this.files.get(f.path);
        const file = old ? old.file : this.newName(f.path);
        try {
          await writeEnc(m, this.dest, file, [{ name: f.path, type: f.file.type, mtime: f.mtime, data: f.file }], this.locks, (d, t) => { partial.set(f, (d / t) * f.size); paint(f.path); });
          this.files.set(f.path, { file, size: f.size, mtime: f.mtime });
          report.done++;
          report.bytes += f.size;
        } catch (e) {
          if (e.code === 'ABORTED') break;
          if (FATAL.includes(e.name)) { fatal = e; break; }
          failed.push({ path: f.path, error: e });
        }
        partial.delete(f);
        settled += f.size + 1;
        count++;
        paint(f.path);
        if (Date.now() - saved > 20000 && !saving) { // por si se cierra la página a medias
          saving = this.saveIndex(m).catch(() => {}).finally(() => { saving = null; saved = Date.now(); });
          await saving;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(LANES, todo.length) }, (_, i) => lane(i ? task.motor() : motor)));
    report.stopped = task.cancelled;
    if (task.cancelled) motor = new Motor(true); // el otro se cerró al cancelar
    if (!task.cancelled && !fatal) this.updated = Date.now();
    progress.phase('Guardando el índice');
    try { await this.saveIndex(motor); } catch (e) { if (!fatal) throw e; }
    motor.close();
    if (fatal) throw fatal;
    return report;
  }
  async remove(paths) { // quita de la copia lo que ya no está en el original
    for (const path of paths) {
      const { dir, name } = await placeOf(this.dest, this.files.get(path).file, false);
      await dir.removeEntry(name).catch((e) => { if (e.name !== 'NotFoundError') throw e; });
      this.files.delete(path);
    }
    const motor = new Motor(true);
    try { await this.saveIndex(motor); } finally { motor.close(); }
  }
  /* Recorre la copia entera: con carpeta, la recupera; sin ella, solo comprueba que todo se abre. */
  async all(task, folder) {
    const motor = task.motor();
    const failed = [];
    const total = this.size;
    let before = 0;
    let i = 0;
    progress.start(this.id, 1, total);
    for (const [path, f] of this.files) {
      task.check();
      const tick = (d) => { progress.kdf = null; progress.goal = (before + d) / Math.max(1, total); progress.phase(folder ? 'Recuperando' : 'Comprobando', nf(i, 0) + ' de ' + nf(this.files.size, 0) + ': ' + baseName(path)); };
      i++;
      tick(0);
      try {
        const p = await this.openFile(motor, path);
        try {
          if (folder) await saveMany(motor, [{ sid: p.sid, index: 0, name: path, size: f.size, mtime: f.mtime }], folder, '', tick);
          else await motor.call('verify', { sid: p.sid }, { progress: tick });
        } finally { if (!motor.closed) await motor.call('close', { sid: p.sid }); }
      } catch (e) {
        if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
        failed.push({ path, error: e });
      }
      before += f.size;
    }
    motor.close();
    return failed;
  }
  wipe() { for (const l of this.locks) C.wipe(l.master); this.files.clear(); }
}

/* ---------- Las copias que recuerda este navegador ----------
 * Solo el acceso a las dos carpetas y la fecha. La clave no se guarda nunca. */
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
const rememberedCopies = () => copiesDB('readonly', (s) => s.getAll()).catch(() => []);
const forgetCopy = (id) => copiesDB('readwrite', (s) => s.delete(id)).catch(() => {});
async function rememberCopy(c) {
  const id = C.hex(c.id);
  try {
    for (const r of await rememberedCopies()) if (r.id !== id && await r.dest.isSameEntry(c.dest)) await forgetCopy(r.id); // la misma, con el índice rehecho
    await copiesDB('readwrite', (s) => s.put({ id, name: c.name, source: c.source, dest: c.dest, updated: c.updated }));
  } catch (e) { /* sin almacenamiento: habrá que elegir las carpetas cada vez */ }
}
async function allow(handle, mode) {
  if (!handle.queryPermission || await handle.queryPermission({ mode }) === 'granted') return true;
  return await handle.requestPermission({ mode }) === 'granted';
}
