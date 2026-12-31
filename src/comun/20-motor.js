/* ---------- Motor: habla con el trabajador en segundo plano ---------- */
const onlyOurs = { createScriptURL(u) { if (/^blob:|^sw\.js$/.test(u)) return u; throw new TypeError('Dirección no permitida'); } };
const trusted = window.trustedTypes ? trustedTypes.createPolicy('cipher', onlyOurs) : onlyOurs;
const workerURL = (() => { // el trabajador se monta con los mismos bloques de esta página
  try {
    const src = ['vendor-core', 'vendor-pq', 'motor', 'trabajador'].map((id) => document.getElementById(id)).filter(Boolean).map((s) => s.textContent).join('\n;\n');
    return trusted.createScriptURL(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  } catch (e) { return null; }
})();
let useWorkers = !!workerURL && typeof Worker === 'function';
let workersRead = true;

/* Safari no deja que un trabajador lea ficheros si la página se ha abierto desde el disco. En ese caso la clave
 * se sigue preparando aparte, pero los datos se cifran en la página. */
async function probeWorkers() {
  if (!useWorkers) return;
  const m = new Motor();
  const late = wait(15000).then(() => { throw new C.CipherError('UNEXPECTED'); });
  try { await Promise.race([m.call('backend'), late]); } catch (e) { useWorkers = false; }
  if (useWorkers) try { await m.call('legible', { source: new Blob(['Cipher']) }); } catch (e) { workersRead = false; }
  m.close();
}

class Motor {
  constructor(forData) { // forData: tendrá que leer ficheros
    this.calls = new Map();
    this.n = 0;
    if (useWorkers && (workersRead || !forData)) {
      this.worker = new Worker(workerURL);
      this.worker.onmessage = (e) => this._receive(e.data);
      this.worker.onerror = (e) => { e.preventDefault(); this._failAll(new C.CipherError('UNEXPECTED', e.message)); };
      this._post = (m) => this.worker.postMessage(m);
    } else {
      const local = window.CipherHost((m) => queueMicrotask(() => this._receive(m)));
      this._post = (m) => { queueMicrotask(() => local(m)); };
    }
  }
  /* on: { chunk: async (bytes), progress: (hecho, total) } */
  call(cmd, args, on) {
    if (this.closed) return Promise.reject(new C.CipherError('ABORTED'));
    const n = ++this.n;
    return new Promise((resolve, reject) => {
      this.calls.set(n, { resolve, reject, on: on || {}, queue: Promise.resolve() });
      this._post({ n, cmd, args });
    });
  }
  _receive(m) {
    const c = this.calls.get(m.n);
    if (!c) return;
    if (m.type === 'progress') { if (c.on.progress) c.on.progress(m.done, m.total); return; }
    // En orden: el resultado espera a que se hayan guardado todos los trozos.
    c.queue = c.queue.then(async () => {
      if (m.type === 'chunk') {
        try { await c.on.chunk(m.data); this._post({ n: m.n, cmd: 'ack' }); } catch (e) { this._post({ n: m.n, cmd: 'abort' }); this.calls.delete(m.n); c.reject(e); }
      } else {
        this.calls.delete(m.n);
        if (m.type === 'done') c.resolve(m.result);
        else c.reject(new C.CipherError(m.code, m.detail || (m.code === 'UNEXPECTED' ? m.message : '')));
      }
    });
  }
  _failAll(e) { for (const c of this.calls.values()) c.reject(e); this.calls.clear(); }
  close() {
    this.closed = true;
    if (this.worker) this.worker.terminate(); else for (const n of this.calls.keys()) this._post({ n, cmd: 'abort' });
    this._failAll(new C.CipherError('ABORTED'));
  }
}

/* Convierte la clave escrita en la clave de verdad. Cada cálculo va en su propio trabajador, que se cierra al
 * acabar: es la única forma de devolver al sistema los cientos de MB que usa. */
const stretchCost = (kdf) => (kdf.id === 2 ? (kdf.p1 / 1024) * kdf.p2 : kdf.p1 / 900); // en «MiB por pasada»
function stretchTime(kdf) { return stretchCost(kdf) * (prefs.speed || 1.4); } // ms, según lo medido en este equipo
async function stretch(kdf, password, version, task) {
  const m = new Motor();
  if (task) task.motors.add(m);
  const t0 = performance.now();
  try {
    const master = await m.call('stretch', { kdf, password, version });
    if (stretchCost(kdf) > 100) { prefs.speed = Math.round(((performance.now() - t0) / stretchCost(kdf)) * 1000) / 1000; savePrefs(); }
    return master;
  } finally { m.close(); if (task) task.motors.delete(m); }
}

/* Algo en marcha que se puede cancelar. */
class Task {
  constructor(show) { // show: dónde se cuenta cómo va
    this.motors = new Set();
    this.cancelled = false;
    this.show = show;
    this.halted = new Promise((_, reject) => { this.halt = () => reject(new C.CipherError('ABORTED')); });
    this.halted.catch(() => {});
  }
  motor() { const m = new Motor(true); this.motors.add(m); return m; }
  check() { if (this.cancelled) throw new C.CipherError('ABORTED'); }
  or(promise) { return Promise.race([promise, this.halted]); } // para lo que no se puede parar: al cancelar, se deja de esperar
  cancel() { this.cancelled = true; this.halt(); for (const m of this.motors) m.close(); }
}
