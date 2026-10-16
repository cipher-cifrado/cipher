(function () {
  'use strict';

  const E = window.CipherEngine;
  const KAT = JSON.parse(document.getElementById('kat').textContent);
  const WORDS = document.getElementById('wordlist').textContent.trim().split(/\s+/);
  const WORKER_SRC = ['hashwasm-src', 'engine-src', 'worker-src']
    .map((id) => document.getElementById(id).textContent).join('\n;\n');
  const te = new TextEncoder();
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  // ------------------------------------------------------------------ preferencias (sin secretos)
  const PREFS_KEY = 'cipher.prefs.v2';
  const prefs = Object.assign({ profile: 'standard', lockMin: 10, clipClear: true, theme: null, words: 7, toDisk: false }, loadPrefs());
  function loadPrefs() { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* almacenamiento no disponible */ } }

  // ------------------------------------------------------------------ estado
  const state = {
    mode: 'text', action: 'encrypt', files: [], keyfile: null, running: false, task: null,
    generated: null, gen: null, weakAck: false, ready: false, useWorker: true,
    urls: [], textResult: null, lastActivity: Date.now(), nextId: 1,
  };

  // ------------------------------------------------------------------ utilidades
  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    const u = ['KB', 'MB', 'GB', 'TB']; let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return n.toLocaleString('es-ES', { maximumFractionDigits: n < 10 ? 2 : 1 }) + ' ' + u[i];
  }
  function fmtDur(s) {
    if (!isFinite(s) || s < 0) return '—';
    if (s < 1) return '<1 s';
    if (s < 60) return Math.round(s) + ' s';
    const m = Math.floor(s / 60); return m + ' min ' + Math.round(s % 60) + ' s';
  }
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) for (const k in props) {
      if (k === 'class') n.className = props[k];
      else if (k === 'text') n.textContent = props[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), props[k]);
      else if (props[k] !== undefined && props[k] !== null) n.setAttribute(k, props[k]);
    }
    for (const c of kids) if (c != null) n.append(c);
    return n;
  }
  function bytesToB64(b) {
    let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64ToBytes(s) {
    const bin = atob(s); const o = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i);
    return o;
  }
  const ARMOR_B = '-----BEGIN CIPHER MESSAGE-----', ARMOR_E = '-----END CIPHER MESSAGE-----';
  function armor(bytes) {
    const b = bytesToB64(bytes); const lines = [];
    for (let i = 0; i < b.length; i += 64) lines.push(b.slice(i, i + 64));
    return ARMOR_B + '\n' + lines.join('\n') + '\n' + ARMOR_E;
  }
  function dearmor(text) {
    const clean = text.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (!clean) throw new E.CipherError('EMPTY', 'Pega el bloque cifrado.');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw new E.CipherError('NOT_CIPHER', 'El texto no es un bloque cifrado válido (Base64).');
    try { return b64ToBytes(clean); } catch (e) { throw new E.CipherError('NOT_CIPHER', 'El texto no es un bloque cifrado válido (Base64).'); }
  }
  function sanitizeName(name) {
    name = String(name || '').replace(/\\/g, '/').split('/').pop();
    name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
    return name.slice(0, 200) || 'descifrado.bin';
  }
  function stripEnc(name) { return /\.enc$/i.test(name) ? name.slice(0, -4) : name + '.dec'; }
  function randIndex(n) {
    const lim = Math.floor(0x100000000 / n) * n; const b = new Uint32Array(1);
    do { crypto.getRandomValues(b); } while (b[0] >= lim);
    return b[0] % n;
  }

  // ------------------------------------------------------------------ toast / avisos
  let toastT = null;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function notify(kind, msg) {
    const box = $('#notice'); box.textContent = '';
    if (msg) box.append(el('div', { class: 'notice ' + kind, text: msg }));
  }

  // ------------------------------------------------------------------ estimación de entropía
  const COMMON = ['password', 'contraseña', 'contrasena', 'qwerty', 'asdf', 'zxcv', 'admin', 'letmein', 'iloveyou', 'teamo',
    'abc123', '123456', '654321', '111111', '000000', 'welcome', 'bienvenido', 'monkey', 'dragon', 'football', 'futbol',
    'madrid', 'barcelona', 'secreto', 'clave', 'hola', 'master', 'login', 'sunshine', 'princesa', 'tqm'];
  // Heurística conservadora: las secuencias de letras pronunciables cuentan como palabras de diccionario.
  function estimateBits(p) {
    if (!p) return 0;
    if (state.generated && p === state.generated.phrase) return state.generated.bits;
    let pool = 0;
    if (/[a-zñ]/.test(p)) pool += 26;
    if (/[A-ZÑ]/.test(p)) pool += 26;
    if (/\d/.test(p)) pool += 10;
    if (/[^\p{L}\p{N}\s]/u.test(p)) pool += 33;
    if (/\s/.test(p)) pool += 1;
    if (/[^\x00-\x7fñÑ]/.test(p)) pool += 40;
    const perChar = Math.log2(Math.max(pool, 2));
    let bits = 0, prevSep = null;
    const parts = p.match(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})|[^\p{L}]/gu) || [];
    for (const part of parts) {
      if (/^\p{L}+$/u.test(part)) {
        const vowels = (part.match(/[aeiouáéíóúü]/gi) || []).length / part.length;
        if (part.length >= 4 && vowels >= 0.25) {
          const low = part.toLowerCase();
          const common = COMMON.some((w) => low.includes(w));
          bits += common ? 4 : Math.min(part.length * perChar, 13 + Math.min(part.length - 4, 6) * 0.7) + (/[A-ZÑ]/.test(part) && /[a-zñ]/.test(part) ? 1.5 : 0);
        } else if (part.length < 4 && vowels >= 0.25) {
          bits += Math.min(part.length * perChar, 8);
        } else {
          const cp = Array.from(part, (c) => c.codePointAt(0));
          for (let i = 0; i < cp.length; i++) {
            const rep = i > 0 && cp[i] === cp[i - 1];
            const seq = i > 1 && cp[i] - cp[i - 1] === cp[i - 1] - cp[i - 2] && Math.abs(cp[i] - cp[i - 1]) <= 2;
            bits += rep || seq ? 0.5 : perChar;
          }
        }
      } else {
        bits += part === prevSep ? 0.5 : perChar;
        prevSep = part;
      }
    }
    const low = p.toLowerCase();
    if (/(012|123|234|345|456|567|678|789|890|987|876|765|654|543|432|321)/.test(low)) bits -= 6;
    const yr = low.match(/(19|20)\d\d/g); if (yr) bits -= yr.length * 7;
    if (/^[\p{L}]+\d{1,4}[^\p{L}\p{N}]?$/u.test(p)) bits *= 0.75; // patrón "Palabra123!"
    return Math.max(0, bits);
  }
  const LEVELS = [
    [28, 'muy débil', '#ff7b7b'], [45, 'débil', '#ff9966'], [60, 'aceptable', '#d4a574'], [80, 'fuerte', '#7be58a'], [Infinity, 'excelente', '#5eead4'],
  ];
  function renderStrength() {
    const p = $('#password').value; const bits = estimateBits(p);
    const lvl = LEVELS.findIndex((l) => bits < l[0]);
    const [, label, color] = LEVELS[lvl];
    const filled = p ? Math.min(5, Math.max(1, Math.ceil(bits / 20))) : 0;
    $$('#strength i').forEach((b, i) => { b.style.background = i < filled ? color : ''; });
    const m = $('#strengthLabel');
    m.textContent = p ? '≈ ' + Math.round(bits) + ' bits · ' + label : '— sin clave';
    m.className = 'meta' + (!p ? '' : bits < 45 ? ' bad' : bits < 60 ? ' warn' : ' good');
  }
  function renderMatch() {
    const p = $('#password').value, c = $('#confirm').value, m = $('#matchLabel');
    if (!c) { m.textContent = ''; m.className = 'meta'; return; }
    const ok = p === c;
    m.textContent = ok ? '✓ coinciden' : (p.startsWith(c) ? '…' : '✗ no coinciden');
    m.className = 'meta ' + (ok ? 'good' : p.startsWith(c) ? '' : 'bad');
  }

  // ------------------------------------------------------------------ generador de frases
  function newPhrase() {
    const k = prefs.words; const w = [];
    for (let i = 0; i < k; i++) w.push(WORDS[randIndex(WORDS.length)]);
    state.gen = { phrase: w.join('-'), bits: k * Math.log2(WORDS.length) };
    $('#genPhrase').textContent = state.gen.phrase;
    $('#genBits').textContent = '≈ ' + state.gen.bits.toFixed(1).replace('.', ',') + ' bits de entropía';
    $('#genCount').textContent = k;
  }

  // ------------------------------------------------------------------ ejecución: worker con respaldo en hilo principal
  let workerURL = null;
  function spawnWorker() {
    if (!state.useWorker) return null;
    try {
      workerURL = workerURL || URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
      return new Worker(workerURL);
    } catch (e) { state.useWorker = false; return null; }
  }
  function runTask(cmd, opts, h) {
    h = h || {};
    let cancelled = false, w = null, rejectFn = null;
    const promise = new Promise((resolve, reject) => {
      rejectFn = reject;
      w = spawnWorker();
      if (w) {
        let q = Promise.resolve();
        w.onmessage = (ev) => {
          const m = ev.data;
          q = q.then(async () => {
            if (cancelled) return;
            try {
              switch (m.type) {
                case 'stage': h.onStage && h.onStage(m.stage); break;
                case 'progress': h.onProgress && h.onProgress(m.done, m.total); break;
                case 'meta': h.onMeta && await h.onMeta(m.meta); break;
                case 'chunk': await h.onChunk(new Uint8Array(m.data), m.extra); w.postMessage({ cmd: 'ack' }); break;
                case 'done': w.terminate(); resolve(m.result); break;
                case 'error': w.terminate(); reject(new E.CipherError(m.code, m.message)); break;
              }
            } catch (err) { cancelled = true; w.terminate(); reject(err); }
          });
        };
        w.onerror = (ev) => {
          ev.preventDefault(); w.terminate();
          reject(new E.CipherError('WORKER', 'Fallo del proceso de cifrado' + (ev.message ? ': ' + ev.message : '.')));
        };
        w.postMessage({ cmd, opts });
      } else {
        const hooks = { onStage: h.onStage, onProgress: h.onProgress, onMeta: h.onMeta, onChunk: h.onChunk, isAborted: () => cancelled };
        const p = cmd === 'selftest' ? E.selfTest(opts.kat)
          : (cmd === 'encrypt' ? E.encrypt : E.decrypt)(Object.assign({}, opts, hooks)).then((r) => ({ meta: r.meta, outSize: r.outSize }));
        p.then(resolve, reject);
      }
    });
    return {
      promise,
      cancel() { if (cancelled) return; cancelled = true; if (w) w.terminate(); rejectFn(new E.CipherError('ABORTED', 'Operación cancelada.')); },
    };
  }

  // Destinos de salida
  class MemorySink {
    constructor() { this.parts = []; this.size = 0; this.name = null; }
    async open(name) { this.name = name; }
    async write(c) { this.parts.push(c); this.size += c.length; }
    async close(type) { const b = new Blob(this.parts, { type: type || 'application/octet-stream' }); this.parts = []; return b; }
    async abort() { this.parts = []; }
  }
  class DirSink {
    constructor(dir) { this.dir = dir; this.size = 0; this.name = null; this.ws = null; }
    async open(name) {
      let base = sanitizeName(name), cand = base, i = 1;
      const dot = base.lastIndexOf('.');
      for (;;) {
        try { await this.dir.getFileHandle(cand); } catch (e) { break; }
        cand = dot > 0 ? base.slice(0, dot) + ' (' + i + ')' + base.slice(dot) : base + ' (' + i + ')'; i++;
      }
      this.name = cand;
      this.fh = await this.dir.getFileHandle(cand, { create: true });
      this.ws = await this.fh.createWritable();
    }
    async write(c) { await this.ws.write(c); this.size += c.length; }
    async close() { await this.ws.close(); return null; }
    async abort() {
      try { if (this.ws) await this.ws.abort(); } catch (e) { /* ya cerrado */ }
      try { if (this.name) await this.dir.removeEntry(this.name); } catch (e) { /* no existía */ }
    }
  }

  // ------------------------------------------------------------------ progreso
  let progT0 = 0, rafPending = false, progData = null;
  function showProgress(label) {
    $('#progress').hidden = false;
    $('#pStage').textContent = label; $('#pPct').textContent = '';
    $('#pLeft').textContent = ''; $('#pRight').textContent = '';
    $('#pBar').classList.add('indet');
    $('#pBar i').style.width = '0'; $('#pBar i').style.background = '';
  }
  function onStage(stage, ctx) {
    if (stage === 'kdf') {
      const prof = ctx && ctx.kdfLabel;
      $('#pStage').textContent = 'Derivando clave' + (prof ? ' · ' + prof : '');
      $('#pBar').classList.add('indet');
      $('#pLeft').textContent = ctx && ctx.prefix ? ctx.prefix : '';
    } else {
      $('#pBar').classList.remove('indet');
      $('#pStage').textContent = (ctx && ctx.verb) || 'Procesando';
      progT0 = performance.now();
    }
  }
  function onProgress(done, total, ctx) {
    progData = { done, total, ctx };
    if (rafPending) return; rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false; const d = progData; if (!d) return;
      const pct = d.total ? d.done / d.total : 1;
      $('#pBar i').style.width = (pct * 100).toFixed(1) + '%';
      $('#pPct').textContent = Math.floor(pct * 100) + '%';
      const el2 = (performance.now() - progT0) / 1000;
      const rate = el2 > 0.05 ? d.done / el2 : 0;
      $('#pLeft').textContent = (d.ctx && d.ctx.prefix ? d.ctx.prefix + ' · ' : '') + fmtBytes(d.done) + ' / ' + fmtBytes(d.total);
      $('#pRight').textContent = rate ? fmtBytes(rate) + '/s · quedan ' + fmtDur((d.total - d.done) / rate) : '';
      if (d.ctx && d.ctx.item) setItemBar(d.ctx.item, pct);
    });
  }

  // ------------------------------------------------------------------ UI: modo y acción
  function setMode(mode) {
    state.mode = mode;
    $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.mode === mode)));
    $('#panel-text').hidden = mode !== 'text';
    $('#panel-file').hidden = mode !== 'file';
    refresh();
  }
  function setAction(action, auto) {
    if (state.action === action) return;
    state.action = action; state.weakAck = false;
    $$('.action-toggle button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.action === action)));
    if (!auto) $('#detect').textContent = '';
    hideTextResult(); notify();
    refresh();
  }
  function refresh() {
    const enc = state.action === 'encrypt';
    $('#confirmField').hidden = !enc;
    $('#genBtn').hidden = !enc;
    if (!enc) $('#genPanel').hidden = true;
    $('#textLabel').textContent = enc ? 'Texto a encriptar' : 'Bloque cifrado';
    $('#textInput').placeholder = enc ? 'Escribe o pega aquí el texto…' : 'Pega aquí el bloque -----BEGIN CIPHER MESSAGE----- …';
    $('#contentTitle').textContent = state.mode === 'text' ? (enc ? 'Texto' : 'Mensaje cifrado') : (enc ? 'Ficheros a cifrar' : 'Ficheros .enc');
    $('#dzText').textContent = state.files.length ? 'Añadir más ficheros' : (enc ? 'Arrastra ficheros o pulsa para seleccionar' : 'Arrastra los ficheros .enc o pulsa para seleccionar');
    $('#dropzone').classList.toggle('compact', state.files.length > 0);
    $('#advCur').textContent = E.PROFILES[prefs.profile].label;
    renderFiles();
    updateRun();
  }
  function updateRun() {
    const btn = $('#runBtn');
    const enc = state.action === 'encrypt';
    btn.textContent = state.running ? (enc ? 'Cifrando…' : 'Descifrando…') : (enc ? 'Encriptar' : 'Desencriptar');
    const pw = $('#password').value;
    const has = state.mode === 'text' ? $('#textInput').value.trim().length > 0 : state.files.some((f) => f.state !== 'done');
    const matchOk = !enc || pw === $('#confirm').value;
    btn.disabled = state.running || !state.ready || !pw || !has || !matchOk;
    btn.classList.toggle('working', state.running);
    $('#cancelBtn').hidden = !state.running;
  }
  function setRunning(on) {
    state.running = on;
    $$('.tab, .action-toggle button, #password, #confirm, #textInput, #fileInput, #kfBtn, #kfClear, #clearFiles, #genBtn, #lockBtn')
      .forEach((n) => { n.disabled = on; });
    $$('.flist .fx:not(.dl)').forEach((n) => { n.disabled = on; });
    updateRun();
  }

  // ------------------------------------------------------------------ detección de blobs
  function inspectText() {
    const v = $('#textInput').value; const box = $('#textInspect');
    $('#textCount').textContent = v.length.toLocaleString('es-ES') + ' caracteres';
    box.textContent = '';
    const t = v.trim();
    if (!t) return;
    const armored = t.startsWith(ARMOR_B);
    let info = null;
    if (armored || (t.length > 60 && /^[A-Za-z0-9+/=\s]+$/.test(t))) {
      try { info = E.describeHeader(E.parseHeader(dearmor(t).subarray(0, 72))); } catch (e) { info = null; }
    }
    if (info) {
      box.textContent = 'Mensaje CIPHER v' + info.version + ' · ' + info.kdf + (info.keyfile ? ' · requiere fichero llave' : '');
      if (state.action === 'encrypt' && armored) { setAction('decrypt', true); $('#detect').textContent = '↳ mensaje cifrado detectado'; }
    }
  }
  async function addFiles(list) {
    for (const file of list) {
      const f = { id: state.nextId++, file, state: 'pending', cipher: null, error: null, result: null };
      try {
        const head = new Uint8Array(await file.slice(0, 72).arrayBuffer());
        f.cipher = E.describeHeader(E.parseHeader(head));
      } catch (e) { f.cipher = null; }
      state.files.push(f);
    }
    const pending = state.files.filter((f) => f.state === 'pending');
    if (pending.length) {
      const allCipher = pending.every((f) => f.cipher), noneCipher = pending.every((f) => !f.cipher);
      if (allCipher && state.action === 'encrypt') { setAction('decrypt', true); $('#detect').textContent = '↳ ficheros cifrados detectados'; }
      else if (noneCipher && state.action === 'decrypt') { setAction('encrypt', true); $('#detect').textContent = '↳ ficheros sin cifrar detectados'; }
    }
    refresh();
  }

  // ------------------------------------------------------------------ lista de ficheros
  function renderFiles() {
    const ul = $('#flist'); ul.textContent = '';
    for (const f of state.files) {
      const sub = el('div', { class: 'fsub' });
      sub.append(fmtBytes(f.file.size));
      if (f.cipher) sub.append(' · ', el('span', { class: 't', text: 'CIPHER v' + f.cipher.version + (f.cipher.keyfile ? ' · requiere llave' : '') }));
      if (f.state === 'err') sub.append(' · ', el('span', { class: 'e', text: f.error }));
      if (f.state === 'done' && f.result) sub.append(' · ', el('span', { class: 'o', text: '→ ' + f.result.name + ' (' + fmtBytes(f.result.size) + ')' + (f.result.onDisk ? ' · guardado en carpeta' : '') }));
      if (f.state === 'skip') sub.append(' · ', el('span', { class: 'e', text: f.error }));
      let btn;
      if (f.state === 'done' && f.result && f.result.blob) {
        btn = el('button', { class: 'fx dl', type: 'button', text: 'Descargar', onclick: () => download(f.result.blob, f.result.name) });
      } else {
        btn = el('button', { class: 'fx', type: 'button', text: '×', 'aria-label': 'Quitar ' + f.file.name, onclick: () => { removeFile(f.id); } });
        if (state.running) btn.disabled = true;
      }
      const li = el('li', { class: 'fitem' + (f.cipher ? ' is-cipher' : ''), 'data-state': f.state, 'data-id': f.id },
        el('div', { class: 'glyph', text: f.cipher ? '⛨' : '¶' }),
        el('div', { class: 'fmeta' }, el('div', { class: 'fname', text: f.file.name, title: f.file.name }), sub),
        btn, el('div', { class: 'fbar' }));
      ul.append(li);
    }
    const n = state.files.length;
    $('#flistFoot').hidden = n === 0;
    const total = state.files.reduce((a, f) => a + f.file.size, 0);
    const done = state.files.filter((f) => f.state === 'done').length;
    $('#flistSum').textContent = n + (n === 1 ? ' fichero · ' : ' ficheros · ') + fmtBytes(total) + (done ? ' · ' + done + ' completados' : '');
    $('#dlAll').hidden = state.files.filter((f) => f.result && f.result.blob).length < 2;
  }
  function setItemBar(id, pct) {
    const li = $('.fitem[data-id="' + id + '"]'); if (!li) return;
    if (li.dataset.state !== 'work') return;
    $('.fbar', li).style.width = (pct * 100).toFixed(1) + '%';
  }
  function removeFile(id) {
    const f = state.files.find((x) => x.id === id);
    state.files = state.files.filter((x) => x.id !== id);
    refresh();
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob); state.urls.push(url);
    const a = el('a', { href: url, download: sanitizeName(name) }); a.style.display = 'none';
    document.body.append(a); a.click(); a.remove();
  }

  // ------------------------------------------------------------------ fichero llave
  async function setKeyfile(file) {
    if (!file) return;
    if (file.size > 512 * 1024 * 1024) { toast('El fichero llave no debe superar 512 MB.'); return; }
    if (file.size === 0) { toast('El fichero llave está vacío.'); return; }
    const digest = await E.sha256(new Uint8Array(await file.arrayBuffer()));
    state.keyfile = { name: file.name, size: file.size, digest };
    const fp = E.hex(digest).slice(0, 16).match(/.{4}/g).join(' ');
    $('#kfName').textContent = file.name;
    $('#kfSub').textContent = fmtBytes(file.size) + ' · huella ' + fp;
    $('#kfInfo').hidden = false;
    $('#kfBtn').textContent = 'Cambiar fichero llave';
  }
  function clearKeyfile() {
    if (state.keyfile) state.keyfile.digest.fill(0);
    state.keyfile = null; $('#kfInfo').hidden = true; $('#kfInput').value = '';
    $('#kfBtn').textContent = '+ Fichero llave';
  }

  // ------------------------------------------------------------------ ejecución principal
  async function run() {
    if (state.running || $('#runBtn').disabled) return;
    const pw = $('#password').value;
    const enc = state.action === 'encrypt';
    notify();
    if (enc) {
      const bits = estimateBits(pw);
      if (bits < 45 && !state.weakAck) {
        state.weakAck = true;
        notify('warn', 'Clave débil (≈ ' + Math.round(bits) + ' bits): un atacante con GPU podría adivinarla. Usa «Generar frase segura» o pulsa de nuevo para cifrar igualmente.');
        return;
      }
    }
    let dir = null;
    if (state.mode === 'file' && prefs.toDisk && window.showDirectoryPicker) {
      try { dir = await window.showDirectoryPicker({ id: 'cipher-out', mode: 'readwrite' }); }
      catch (e) { notify('info', 'No se eligió carpeta de destino; operación cancelada.'); return; }
    }
    setRunning(true);
    hideTextResult();
    try {
      if (state.mode === 'text') await runText(pw);
      else await runFiles(pw, dir);
    } finally {
      state.task = null;
      setRunning(false);
      state.weakAck = false;
    }
  }

  function kdfLabelFor(encrypting, info) {
    if (encrypting) return E.PROFILES[prefs.profile].label;
    return info ? info.kdf : '';
  }

  async function runText(pw) {
    const enc = state.action === 'encrypt';
    const kfd = state.keyfile ? state.keyfile.digest : null;
    const sink = new MemorySink();
    showProgress('Preparando');
    const t0 = performance.now();
    let meta = null;
    try {
      if (enc) {
        const data = te.encode($('#textInput').value);
        const ctx = { verb: 'Cifrando', kdfLabel: kdfLabelFor(true) };
        state.task = runTask('encrypt', { kind: 'text', data, password: pw, keyfileDigest: kfd, profile: prefs.profile }, {
          onStage: (s) => onStage(s, ctx), onProgress: (d, t) => onProgress(d, t, ctx), onChunk: (c) => sink.write(c),
        });
        await state.task.promise;
        const bytes = new Uint8Array(await (await sink.close()).arrayBuffer());
        finishProgress('Cifrado completado');
        showTextResult(armor(bytes), true, fmtBytes(bytes.length) + ' · ' + Math.round(performance.now() - t0) + ' ms');
      } else {
        const bytes = dearmor($('#textInput').value);
        let info = null; try { info = E.describeHeader(E.parseHeader(bytes.subarray(0, 72))); } catch (e) { /* lo valida el motor */ }
        const ctx = { verb: 'Descifrando', kdfLabel: kdfLabelFor(false, info) };
        state.task = runTask('decrypt', { source: bytes, password: pw, keyfileDigest: kfd, legacyKind: 'text' }, {
          onStage: (s) => onStage(s, ctx), onProgress: (d, t) => onProgress(d, t, ctx), onMeta: (m) => { meta = m; }, onChunk: (c) => sink.write(c),
        });
        const r = await state.task.promise; meta = (r && r.meta) || meta;
        const blob = await sink.close(meta && meta.m);
        finishProgress('Descifrado y verificado');
        const ms = Math.round(performance.now() - t0) + ' ms';
        if (meta && meta.t === 'file') {
          // Un fichero empaquetado como texto: se ofrece para descargar
          const name = sanitizeName(meta.n || 'descifrado.bin');
          showTextResult('Contenido: fichero «' + name + '» (' + fmtBytes(blob.size) + '). Usa «Descargar».', false, ms, { blob, name });
        } else {
          let text;
          try { text = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer()); }
          catch (e) { throw new E.CipherError('NOT_TEXT', 'El contenido descifrado no es texto UTF-8.'); }
          showTextResult(text, false, fmtBytes(blob.size) + ' · v' + (meta ? meta.version : '?') + ' · ' + ms);
        }
      }
    } catch (err) {
      await sink.abort();
      failProgress(err);
    }
  }

  async function runFiles(pw, dir) {
    const enc = state.action === 'encrypt';
    const kfd = state.keyfile ? state.keyfile.digest : null;
    const queue = state.files.filter((f) => f.state !== 'done');
    let ok = 0, bad = 0, cancelled = false;
    showProgress('Preparando');
    for (let qi = 0; qi < queue.length; qi++) {
      const f = queue[qi];
      const prefix = queue.length > 1 ? (qi + 1) + '/' + queue.length : '';
      f.error = null;
      if (!enc && !f.cipher) { f.state = 'err'; f.error = 'no es un fichero CIPHER'; bad++; renderFiles(); continue; }
      if (enc && f.cipher) { f.state = 'err'; f.error = 'ya está cifrado (cambia a Desencriptar)'; bad++; renderFiles(); continue; }
      if (!enc && f.cipher.keyfile && !kfd) { f.state = 'err'; f.error = 'falta el fichero llave'; bad++; renderFiles(); continue; }
      f.state = 'work'; renderFiles(); setItemBar(f.id, 0);
      const sink = dir ? new DirSink(dir) : new MemorySink();
      const ctx = { verb: (enc ? 'Cifrando ' : 'Descifrando ') + f.file.name, kdfLabel: kdfLabelFor(enc, f.cipher), prefix, item: f.id };
      let meta = null;
      try {
        if (enc) {
          await sink.open(f.file.name + '.enc');
          state.task = runTask('encrypt', {
            kind: 'file', file: f.file, name: f.file.name, mime: f.file.type, mtime: f.file.lastModified,
            password: pw, keyfileDigest: kfd, profile: prefs.profile,
          }, { onStage: (s) => onStage(s, ctx), onProgress: (d, t) => onProgress(d, t, ctx), onChunk: (c) => sink.write(c) });
        } else {
          state.task = runTask('decrypt', { source: f.file, password: pw, keyfileDigest: kfd, legacyKind: 'file' }, {
            onStage: (s) => onStage(s, ctx), onProgress: (d, t) => onProgress(d, t, ctx),
            onMeta: async (m) => {
              meta = m;
              const name = m.n ? sanitizeName(m.n) : (m.t === 'text' ? sanitizeName(stripEnc(f.file.name)) + '.txt' : sanitizeName(stripEnc(f.file.name)));
              await sink.open(name);
            },
            onChunk: (c) => sink.write(c),
          });
        }
        await state.task.promise;
        const size = sink.size;
        const blob = await sink.close(!enc && meta && meta.m);
        f.state = 'done'; f.result = { name: sink.name, size, blob, onDisk: !!dir }; ok++;
      } catch (err) {
        await sink.abort();
        if (err.code === 'ABORTED') { f.state = 'pending'; cancelled = true; renderFiles(); break; }
        f.state = 'err'; f.error = err.message.replace(/\.$/, '').toLowerCase(); bad++;
        if (err.code === 'BAD_KEY' && queue.length > 1) { /* sigue con el resto: pueden tener otra clave */ }
      }
      renderFiles();
    }
    if (cancelled) { failProgress(new E.CipherError('ABORTED', 'Operación cancelada. No se ha guardado ningún resultado parcial.')); return; }
    const verb = enc ? 'cifrado' : 'descifrado y verificado';
    if (bad === 0) {
      finishProgress(ok === 1 ? '1 fichero ' + verb : ok + ' ficheros ' + (enc ? 'cifrados' : 'descifrados y verificados'));
      if (!dir && ok === 1) { const f = state.files.find((x) => x.result && x.result.blob && queue.includes(x)); if (f) download(f.result.blob, f.result.name); }
      if (dir) notify('ok', 'Guardado en la carpeta elegida.');
    } else {
      finishProgress(ok + ' correctos · ' + bad + ' con error', true);
      notify('err', bad === 1 ? 'Un fichero no se pudo procesar; el motivo aparece en la lista.' : bad + ' ficheros no se pudieron procesar; el motivo aparece en la lista.');
    }
  }

  function finishProgress(label, partial) {
    $('#pBar').classList.remove('indet');
    $('#pBar i').style.width = '100%';
    $('#pBar i').style.background = partial ? 'var(--warn)' : 'var(--ok)';
    $('#pStage').textContent = label; $('#pPct').textContent = partial ? '' : '✓';
    $('#pRight').textContent = ''; $('#pLeft').textContent = '';
  }
  function failProgress(err) {
    $('#pBar').classList.remove('indet');
    $('#pBar i').style.width = '100%'; $('#pBar i').style.background = 'var(--err)';
    $('#pStage').textContent = err.code === 'ABORTED' ? 'Cancelado' : 'Error';
    $('#pPct').textContent = ''; $('#pRight').textContent = ''; $('#pLeft').textContent = '';
    notify(err.code === 'ABORTED' ? 'info' : 'err', err.message || String(err));
  }

  // ------------------------------------------------------------------ resultado de texto
  function showTextResult(text, isCipher, meta, file) {
    state.textResult = { text, isCipher, file };
    $('#trState').textContent = isCipher ? 'Cifrado' : 'Descifrado · íntegro';
    $('#trMeta').textContent = meta || '';
    const out = $('#trOut'); out.value = text; out.classList.toggle('plain', !isCipher);
    out.style.minHeight = isCipher ? '150px' : '120px';
    $('#trCopy').hidden = !!file;
    $('#trSave').textContent = file ? 'Descargar fichero' : 'Descargar .txt';
    $('#textResult').hidden = false;
  }
  function hideTextResult() {
    state.textResult = null; $('#trOut').value = ''; $('#textResult').hidden = true;
  }
  let clipT = null;
  async function copyResult() {
    const r = state.textResult; if (!r) return;
    try { await navigator.clipboard.writeText(r.text); }
    catch (e) { const o = $('#trOut'); o.select(); document.execCommand('copy'); o.setSelectionRange(0, 0); }
    $('#trCopy').textContent = 'Copiado ✓'; setTimeout(() => { $('#trCopy').textContent = 'Copiar'; }, 1500);
    if (!r.isCipher && prefs.clipClear) {
      clearTimeout(clipT);
      toast('Copiado. El portapapeles se limpiará en 60 s.');
      clipT = setTimeout(async () => {
        try { await navigator.clipboard.writeText(''); toast('Portapapeles limpiado.'); } catch (e) { /* sin foco: el navegador no lo permite */ }
      }, 60000);
    }
  }

  // ------------------------------------------------------------------ bloqueo / borrado
  function hasSecrets() {
    return !!($('#password').value || $('#confirm').value || $('#textInput').value || state.keyfile || state.textResult || state.files.length);
  }
  function wipe(reason) {
    if (state.running && state.task) state.task.cancel();
    $('#password').value = ''; $('#confirm').value = ''; $('#textInput').value = '';
    $('#password').type = 'password'; $('#confirm').type = 'password'; $('#reveal').textContent = 'Ver';
    clearKeyfile(); hideTextResult();
    state.files = []; state.generated = null; state.gen = null; $('#genPanel').hidden = true; $('#genPhrase').textContent = '';
    for (const u of state.urls) URL.revokeObjectURL(u); state.urls = [];
    $('#progress').hidden = true; notify(); $('#textInspect').textContent = ''; $('#detect').textContent = '';
    $('#fileInput').value = '';
    renderStrength(); renderMatch(); inspectText(); refresh();
    if (reason) toast(reason);
  }
  function touch() { state.lastActivity = Date.now(); }
  setInterval(() => {
    if (!prefs.lockMin || state.running) return;
    if (Date.now() - state.lastActivity > prefs.lockMin * 60000 && hasSecrets()) {
      wipe('Sesión bloqueada por inactividad: se ha borrado todo.');
    }
  }, 10000);

  // ------------------------------------------------------------------ tema
  function applyTheme() {
    if (prefs.theme) document.documentElement.setAttribute('data-theme', prefs.theme);
    else document.documentElement.removeAttribute('data-theme');
  }
  function toggleTheme() {
    const dark = prefs.theme ? prefs.theme === 'dark' : !matchMedia('(prefers-color-scheme: light)').matches;
    prefs.theme = dark ? 'light' : 'dark'; savePrefs(); applyTheme();
  }

  // ------------------------------------------------------------------ autotest
  async function selfTest() {
    const fatal = (msg) => { const b = $('#fatal'); b.textContent = msg; b.hidden = false; };
    if (!window.crypto || !crypto.subtle) {
      fatal('Este navegador no expone Web Crypto en esta página. Ábrela como fichero local (file://) o desde https.');
      $('#stBadge').textContent = 'Sin Web Crypto'; $('#stBadge').classList.add('bad'); $('#stPulse').classList.add('bad');
      return;
    }
    let results;
    try {
      const t = runTask('selftest', { kat: KAT });
      results = await Promise.race([t.promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
    } catch (e) {
      state.useWorker = false; // el worker no arranca en este entorno: todo en el hilo principal
      try { results = await E.selfTest(KAT); } catch (e2) { results = [{ name: 'Motor', ok: false, error: String(e2) }]; }
    }
    const okCount = results.filter((r) => r.ok).length;
    const allOk = okCount === results.length;
    const argonOk = results.some((r) => r.name === 'Argon2id' && r.ok);
    const list = $('#stList'); list.textContent = '';
    for (const r of results) list.append(el('li', null, el('span', { text: r.name }), el('span', { class: r.ok ? 'ok' : 'bad', text: r.ok ? '✓ ' + r.ms + ' ms' : '✗ ' + (r.error || 'fallo') })));
    list.append(el('li', null, el('span', { text: 'Ejecución' }), el('span', { class: 'ok', text: state.useWorker ? 'Web Worker' : 'hilo principal' })));
    $('#stSummary').textContent = okCount + '/' + results.length;
    $('#stBadge').textContent = allOk ? 'Autotest ✓ ' + okCount + '/' + results.length : 'Autotest ✗';
    $('#stBadge').classList.add(allOk ? 'ok' : 'bad');
    $('#stPulse').classList.add(allOk ? 'ok' : 'bad');
    if (allOk) state.ready = true;
    else if (!argonOk && results.filter((r) => !r.ok).every((r) => r.name === 'Argon2id' || r.name === 'Contenedor v2' || r.name === 'Detección de manipulación' || r.name === 'Clave incorrecta')) {
      // WebAssembly bloqueado: solo queda PBKDF2
      state.ready = true; prefs.profile = 'compat';
      $$('input[name=profile]').forEach((r) => { r.checked = r.value === 'compat'; r.disabled = r.value !== 'compat'; });
      fatal('WebAssembly no está disponible: Argon2id desactivado. Se usará PBKDF2 (perfil Compatible) y no podrás abrir blobs cifrados con Argon2id.');
    } else {
      fatal('El autotest criptográfico ha fallado. Por seguridad, la aplicación queda desactivada en este navegador.');
    }
    updateRun();
  }

  // ------------------------------------------------------------------ eventos
  $$('.tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
  $('.tabs').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const m = state.mode === 'text' ? 'file' : 'text'; setMode(m); $('#tab-' + m).focus(); }
  });
  $$('.action-toggle button').forEach((b) => b.addEventListener('click', () => setAction(b.dataset.action)));

  $('#password').addEventListener('input', () => {
    if (state.generated && $('#password').value !== state.generated.phrase) state.generated = null;
    state.weakAck = false; renderStrength(); renderMatch(); updateRun();
  });
  $('#confirm').addEventListener('input', () => { renderMatch(); updateRun(); });
  $('#reveal').addEventListener('click', () => {
    const show = $('#password').type === 'password';
    $('#password').type = show ? 'text' : 'password'; $('#confirm').type = show ? 'text' : 'password';
    $('#reveal').textContent = show ? 'Ocultar' : 'Ver';
  });

  $('#genBtn').addEventListener('click', () => { const p = $('#genPanel'); p.hidden = !p.hidden; if (!p.hidden && !state.gen) newPhrase(); });
  $('#genNew').addEventListener('click', newPhrase);
  $('#genMinus').addEventListener('click', () => { prefs.words = Math.max(5, prefs.words - 1); savePrefs(); newPhrase(); });
  $('#genPlus').addEventListener('click', () => { prefs.words = Math.min(12, prefs.words + 1); savePrefs(); newPhrase(); });
  $('#genCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(state.gen.phrase); toast('Frase copiada.'); } catch (e) { toast('No se pudo copiar.'); }
  });
  $('#genUse').addEventListener('click', () => {
    state.generated = Object.assign({}, state.gen);
    $('#password').value = state.gen.phrase; $('#confirm').value = state.gen.phrase;
    $('#password').type = 'text'; $('#confirm').type = 'text'; $('#reveal').textContent = 'Ocultar';
    $('#genPanel').hidden = true; state.gen = null;
    renderStrength(); renderMatch(); updateRun();
    toast('Frase aplicada. Apúntala antes de cifrar.');
  });

  $('#kfBtn').addEventListener('click', () => $('#kfInput').click());
  $('#kfInput').addEventListener('change', (e) => { if (e.target.files[0]) setKeyfile(e.target.files[0]); });
  $('#kfClear').addEventListener('click', clearKeyfile);

  $$('input[name=profile]').forEach((r) => {
    r.checked = r.value === prefs.profile;
    r.addEventListener('change', () => { if (r.checked) { prefs.profile = r.value; savePrefs(); refresh(); } });
  });
  $('#lockSel').value = String(prefs.lockMin);
  $('#lockSel').addEventListener('change', (e) => { prefs.lockMin = +e.target.value; savePrefs(); });
  $('#clipSel').checked = !!prefs.clipClear;
  $('#clipSel').addEventListener('change', (e) => { prefs.clipClear = e.target.checked; savePrefs(); });
  if (window.showDirectoryPicker) {
    $('#diskRow').hidden = false; $('#diskSel').checked = !!prefs.toDisk;
    $('#diskSel').addEventListener('change', (e) => { prefs.toDisk = e.target.checked; savePrefs(); });
  } else prefs.toDisk = false;

  $('#textInput').addEventListener('input', () => { inspectText(); updateRun(); });

  const dz = $('#dropzone');
  $('#fileInput').addEventListener('change', (e) => { addFiles(Array.from(e.target.files)); e.target.value = ''; });
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.remove('drag'); $('#droppage').hidden = true; if (!state.running) addFiles(Array.from(e.dataTransfer.files)); });
  // Soltar ficheros en cualquier parte de la página
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files') && !state.running) { dragDepth++; $('#droppage').hidden = false; } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#droppage').hidden = true; });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; $('#droppage').hidden = true;
    if (state.running || !e.dataTransfer.files.length) return;
    if (state.mode !== 'file') setMode('file');
    addFiles(Array.from(e.dataTransfer.files));
  });
  $('#clearFiles').addEventListener('click', () => { state.files = []; $('#progress').hidden = true; notify(); refresh(); });
  $('#dlAll').addEventListener('click', async () => {
    for (const f of state.files) if (f.result && f.result.blob) { download(f.result.blob, f.result.name); await new Promise((r) => setTimeout(r, 350)); }
  });

  $('#runBtn').addEventListener('click', run);
  $('#cancelBtn').addEventListener('click', () => { if (state.task) state.task.cancel(); });
  $('#trCopy').addEventListener('click', copyResult);
  $('#trSave').addEventListener('click', () => {
    const r = state.textResult; if (!r) return;
    if (r.file) return download(r.file.blob, r.file.name);
    download(new Blob([r.text], { type: 'text/plain;charset=utf-8' }), (r.isCipher ? 'mensaje-cifrado-' : 'mensaje-') + new Date().toISOString().slice(0, 10) + '.txt');
  });
  $('#trClear').addEventListener('click', () => { hideTextResult(); $('#progress').hidden = true; });
  $('#lockBtn').addEventListener('click', () => wipe('Bloqueado: claves, textos y resultados borrados.'));
  $('#themeBtn').addEventListener('click', toggleTheme);
  $('#stBadge').addEventListener('click', () => { const d = $('#stDetails'); d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  const openLicense = () => { const d = $('#licDetails'); d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  $('#licBadge').addEventListener('click', openLicense);
  $('#licLink').addEventListener('click', openLicense);

  document.addEventListener('keydown', (e) => {
    touch();
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
    if (e.key === 'Escape' && state.running && state.task) state.task.cancel();
  });
  ['pointerdown', 'input', 'wheel', 'touchstart'].forEach((ev) => document.addEventListener(ev, touch, { passive: true }));
  window.addEventListener('beforeunload', (e) => { if (state.running) { e.preventDefault(); e.returnValue = ''; } });

  // ------------------------------------------------------------------ arranque
  applyTheme();
  renderStrength();
  refresh();
  selfTest();
})();
