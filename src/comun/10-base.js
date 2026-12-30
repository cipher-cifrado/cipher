/* ---------- Utilidades de la página ---------- */
const C = window.Cipher;
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const te = new TextEncoder();
const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ink = (name) => getComputedStyle(root).getPropertyValue('--' + name).trim(); // un color del tema actual
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* Crea elementos sin pasar nunca por innerHTML: nada de lo que venga dentro de un cifrado puede colar código. */
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return n;
}
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}
const button = (label, onclick, opts) => el('button', Object.assign({ type: 'button', class: 'b', onclick }, opts), opts && opts.icon ? icon(opts.icon) : null, el('span', { text: label }));

/* Los formularios no se envían nunca: hay visores que muestran la página con los envíos prohibidos. */
function onEnter(inputs, run) {
  for (const i of inputs) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } });
}

const nf = (n, d) => n.toLocaleString('es-ES', { maximumFractionDigits: d });
function bytes(n) {
  if (n < 1000) return n + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < 3);
  return nf(n, n < 10 ? 1 : 0) + ' ' + units[i];
}
const plural = (n, one, many) => nf(n, 0) + ' ' + (n === 1 ? one : many);
const listed = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1]);
const dateTime = (ms) => new Date(ms).toLocaleString('es-ES', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fingerprint = (b, n) => C.hex(b.subarray(0, n)).toUpperCase().match(/.{4}/g).join(' ');
const sealNumber = (id) => fingerprint(id, 4);
const boxNumber = (id) => fingerprint(id, 8); // el de un buzón es más largo: sirve para comprobar que es el auténtico

/* ---------- Preferencias (nada secreto) ---------- */
const PREFS = 'cipher.v2';
const prefs = Object.assign({ theme: '', lock: 10, clip: true, words: 6, speed: 0 }, (() => { try { return JSON.parse(localStorage.getItem(PREFS)) || {}; } catch (e) { return {}; } })());
function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* sin almacenamiento: no pasa nada */ } }

/* Los errores del motor ya vienen explicados; los del navegador, no. */
const BROWSER_ERRORS = {
  QuotaExceededError: 'No queda sitio para guardarlo.',
  NotAllowedError: 'El navegador no ha dado permiso para guardar ahí.',
  NoModificationAllowedError: 'Otro programa está usando ese fichero.',
  NotFoundError: 'El fichero ya no está donde estaba.',
  NotReadableError: 'No se puede leer el fichero. Puede que lo esté usando otro programa o que haya cambiado.',
  SecurityError: 'El navegador no deja usar esa carpeta. Elige otra.',
};
const explain = (e) => (e && e.name !== 'CipherError' && BROWSER_ERRORS[e.name]) || (e && e.message) || 'Algo ha fallado.';

/* ---------- Avisos breves ---------- */
let toastTimer = 0;
function toast(text) {
  const t = $('#toast');
  const hide = () => { delete t.dataset.on; if (t.hidePopover) t.hidePopover(); };
  hide();
  t.textContent = text;
  $('#voz').textContent = text; // para los lectores de pantalla
  t.dataset.on = '';
  if (t.showPopover) t.showPopover(); // por encima también de las ventanas
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, 3200);
}

/* ---------- Nombres de fichero ---------- */
// Caracteres invisibles o que invierten el orden del texto: con ellos «factura_fdp.exe» se ve como «factura_exe.pdf».
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
function safePart(s) {
  s = String(s).replace(HIDDEN, '').replace(/[<>:"|?*\\/]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s;
  return s.slice(0, 200) || 'sin nombre';
}
const safePath = (name) => String(name).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..').map(safePart).join('/') || 'sin nombre';
const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);
const extension = (name) => { const m = /\.([a-z0-9]{1,8})$/i.exec(name); return m ? m[1].toLowerCase() : ''; };
const PROGRAMS = new Set('exe msi scr com bat cmd ps1 vbs vbe js jse wsf hta lnk jar app dmg pkg apk deb rpm sh reg iso img docm xlsm pptm html htm svg'.split(' '));
/* Dos cosas no pueden llamarse igual en la misma carpeta: la segunda pasa a ser «nombre (2)». */
function uniqueNames(names) {
  const used = new Set();
  return names.map((n) => {
    let out = n;
    for (let i = 2; used.has(out.toLowerCase()); i++) {
      const cut = n.lastIndexOf('/') + 1;
      const dot = n.lastIndexOf('.');
      out = dot > cut ? n.slice(0, dot) + ' (' + i + ')' + n.slice(dot) : n + ' (' + i + ')';
    }
    used.add(out.toLowerCase());
    return out;
  });
}

/* ---------- Portapapeles ---------- */
let clipTimer = 0;
async function copy(text, secret) {
  try { await navigator.clipboard.writeText(text); } catch (e) {
    const t = el('textarea', { class: 'fuera', 'aria-hidden': 'true' });
    t.value = text;
    document.body.append(t);
    t.select();
    const done = document.execCommand('copy');
    t.remove();
    if (!done) { toast('El navegador no ha dejado copiar. Selecciona el texto y cópialo a mano.'); return false; }
  }
  clearTimeout(clipTimer);
  if (secret && prefs.clip) {
    clipTimer = setTimeout(() => navigator.clipboard.writeText('').then(() => toast('Portapapeles vaciado.'), () => {}), 60000);
    toast('Copiado. El portapapeles se vaciará en un minuto.');
  } else toast('Copiado.');
  return true;
}
