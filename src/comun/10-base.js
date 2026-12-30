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
// Abierta desde el disco, cualquier otra página puede haberlos tocado: solo valen los que se pueden elegir
prefs.words = Math.min(12, Math.max(5, Math.floor(+prefs.words) || 6));
if (![0, 2, 5, 10, 30].includes(prefs.lock)) prefs.lock = 10;
if (!(prefs.speed > 0 && prefs.speed < 1000)) prefs.speed = 0;
function savePrefs() { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* sin almacenamiento: no pasa nada */ } }

/* Los errores del navegador, dichos en cristiano. */
const BROWSER_ERRORS = {
  QuotaExceededError: 'No queda sitio para guardarlo.',
  NotAllowedError: 'El navegador no ha dado permiso para guardar ahí.',
  NoModificationAllowedError: 'Otro programa está usando ese fichero.',
  NotFoundError: 'El fichero ya no está donde estaba.',
  NotReadableError: 'No se puede leer el fichero. Puede que lo esté usando otro programa o que haya cambiado.',
  SecurityError: 'El navegador no deja usar esa carpeta. Elige otra.',
  InvalidStateError: 'El fichero ha cambiado mientras se usaba. Inténtalo otra vez.',
  AbortError: 'El navegador ha interrumpido la operación. Inténtalo otra vez.',
  TypeMismatchError: 'Hay una carpeta que se llama igual que el fichero, o al revés.',
};
function explain(e) {
  if (!e) return 'Algo ha fallado.';
  if (typeof e.code === 'string') return e.message; // los nuestros ya vienen explicados
  if (/name is not allowed/i.test(e.message)) return 'El navegador no deja crear un fichero con ese nombre.';
  return BROWSER_ERRORS[e.name] || 'Ha fallado algo que Cipher no esperaba (' + e.name + ': ' + e.message + ').';
}

/* ---------- Avisos breves ---------- */
let toastTimer = 0;
function hideToast() { const t = $('#toast'); clearTimeout(toastTimer); delete t.dataset.on; if (t.hidePopover) t.hidePopover(); }
function toast(text, ms) { // sin tiempo, lo que se tarda en leerlo
  const t = $('#toast');
  hideToast();
  t.textContent = text;
  $('#voz').textContent = text; // para los lectores de pantalla
  t.dataset.on = '';
  if (t.showPopover) t.showPopover(); // por encima también de las ventanas
  toastTimer = setTimeout(hideToast, ms || Math.max(3200, text.length * 70));
}

/* ---------- Nombres de fichero ---------- */
// Caracteres invisibles o que invierten el orden del texto: con ellos «factura_fdp.exe» se ve como «factura_exe.pdf».
// (U+200C y U+200D se respetan: forman parte de algunos emojis y no engañan a nadie.)
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const MAX_NAME = 240; // los sistemas admiten 255
function safePart(s) {
  s = String(s).replace(HIDDEN, '').replace(/[<>:"|?*\\/]/g, '_').replace(/^\s+|[\s.]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s;
  if (s.length > MAX_NAME) { // se acorta sin perder la extensión ni partir un emoji
    const [ext] = /\.[^.\s]{1,15}$/.exec(s) || [''];
    s = s.slice(0, MAX_NAME - ext.length).replace(/[\ud800-\udbff]$/, '') + ext;
  }
  return s || 'sin nombre';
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
const STILL_THERE = 'Lo que copiaste sigue en el portapapeles. Copia cualquier otra cosa para borrarlo.';
const canEmptyClipboard = () => navigator.permissions.query({ name: 'clipboard-write' }).then((p) => p.state === 'granted').catch(() => false); // solo Chrome y Edge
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
  if (!secret || !prefs.clip) toast('Copiado.');
  else if (!(await canEmptyClipboard())) toast('Copiado. Cuando lo hayas pegado, copia cualquier otra cosa para que no se quede en el portapapeles.');
  else {
    // El navegador solo deja vaciarlo si esta página está delante. Si no lo está, se dice al volver.
    clipTimer = setTimeout(() => navigator.clipboard.writeText('').then(() => toast('Portapapeles vaciado.'), () => addEventListener('focus', () => toast(STILL_THERE), { once: true })), 60000);
    toast('Copiado. Si sigues en esta página, el portapapeles se vaciará en un minuto.');
  }
  return true;
}
