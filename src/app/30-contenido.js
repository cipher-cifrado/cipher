/* ---------- Estado ---------- */
const S = {
  items: [],          // { id, path, file, info }: info es lo que dice la cabecera si ya está cifrado
  wrap: false,        // cifrar otra vez lo que ya está cifrado
  onlySealed: false,  // de una mezcla, abrir solo lo cifrado
  given: [],          // con el índice de una copia, los .enc que se han elegido a la vez: [{ file, path }]
  phrase: null,       // frase creada por la aplicación: { text, bits }
  name: '',           // nombre que tenía, si se está modificando algo ya cifrado
  keyfile: null,      // { name, digest }
  reading: null,      // el que se está leyendo para eso
  to: null,           // buzón de destino: { name, publicKey }
  mailbox: null,      // buzón propio con el que abrir: { name, seed }
  nextId: C.random(16),
  task: null, result: null, ready: false,
};
let counter = 0;
const byName = new Intl.Collator('es', { numeric: true });
const ui = {};
for (const id of ['formulario', 'hoja', 'texto', 'lista', 'mezcla', 'resumen', 'vaciar', 'para', 'reparto', 'clave', 'repite', 'medidor', 'fuerza', 'mayusculas', 'frase', 'coincide', 'mas', 'recuperacion', 'maximo', 'error', 'accion', 'falta', 'sello']) ui[id] = document.getElementById(id);
const formSeal = new Seal(ui.sello);

const sealedItems = () => S.items.filter((i) => i.info);
const whole = (i) => i.original || i.file; // un .txt con un mensaje cifrado dentro lleva más cosas: al cifrarlo, va entero
const plainItems = () => S.items.filter((i) => !i.info);
const hasText = () => ui.texto.value.trim() !== '';
function mode() {
  const sealed = sealedItems().length;
  if (!sealed || S.wrap) return 'cifrar';
  return S.onlySealed || (!plainItems().length && !hasText()) ? 'abrir' : 'cifrar';
}
const separate = () => !ui.reparto.hidden && $('input[name=reparto]:checked').value === 'separado';

/* En un móvil o una tableta. El iPad dice que es un Mac, pero se toca. */
const agent = navigator.userAgent;
const isApple = /iPhone|iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(agent);
const isMobile = isApple || isAndroid;
/* ¿Deja el navegador elegir una carpeta? En el ordenador, siempre. En el móvil, solo desde 2025: los de antes dicen que sí,
 * pero abren la ventana de elegir ficheros. */
const canPickFolder = 'webkitdirectory' in document.createElement('input') && (() => {
  const from = (re, major, minor) => { const m = re.exec(agent); return !!m && (+m[1] > major || (+m[1] === major && +(m[2] || 0) >= minor)); };
  if (isApple) return from(/Version\/(\d+)\.(\d+)/, 18, 4) || from(/ OS (\d+)_(\d+)/, 18, 4);
  if (!isAndroid || window.showDirectoryPicker) return true;
  return !/SamsungBrowser|; wv\)/.test(agent) && (from(/Chrome\/(\d+)/, 133, 0) || from(/Firefox\/(\d+)/, 142, 0));
})();
const isEmpty = () => !S.items.length && !hasText();

/* ---------- Añadir cosas ---------- */
async function addFiles(list) { // [{ file, path }]
  showError(null);
  if (!S.items.length && list.length > 1) { // la carpeta de una copia: con el índice basta para empezar, y los demás no se tocan aún
    const index = list.filter(({ file }) => file.name === INDEX);
    const rest = list.filter(({ file }) => file.name !== INDEX && !JUNK.test(file.name));
    if (index.length === 1 && rest.every(({ file }) => /\.enc$/i.test(file.name))) { S.given = around(index[0], rest); list = index; }
  }
  const many = list.length > 400;
  if (list.length > 1) list.sort((a, b) => byName.compare(a.path || a.file.name, b.path || b.file.name));
  for (const { file, path } of list) {
    const item = { id: ++counter, file, path: path || file.name, info: null };
    const ext = extension(file.name);
    try {
      if (!many || ext === 'enc') {
        const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
        if (head.length === 5 && head[0] === 0x42 && head[1] === 0x43 && head[2] === 0x50 && head[3] === 0x48) item.info = await C.inspect(file);
        else if (file.size < 3e6 && /^(txt|eml|md|text|asc)$/.test(ext) || file.size < 9e7 && /^html?$/.test(ext) && /<\x21-- Sobre de Cipher/.test(await file.slice(0, 400).text())) {
          const b = ext.startsWith('htm') ? envelopeContent(await file.text()) : C.findMessage(await file.text());
          if (b) { item.info = await C.inspect(b); item.original = file; item.file = new Blob([b]); }
        }
      }
    } catch (e) {
      if (e.name === 'CipherError') item.bad = e.message; // tiene la marca de Cipher pero está roto o es de otra versión
    }
    S.items.push(item);
  }
  S.wrap = false;
  S.onlySealed = false;
  render();
  if (mode() === 'abrir' && !$('#campo-clave').hidden) ui.clave.focus();
}
async function addMessage(b) {
  try {
    const info = await C.inspect(b);
    S.items.push({ id: ++counter, file: new Blob([b]), path: 'Mensaje cifrado', info, message: true });
    S.wrap = false;
    render();
    ui.clave.focus();
  } catch (e) { showError(e); }
}
/* Carpetas arrastradas: hay que recorrerlas a mano. */
async function fromDrop(dt) {
  const entries = [...dt.items || []].filter((i) => i.kind === 'file').map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  if (!entries.length || entries.includes(null)) return [...dt.files].map((file) => ({ file }));
  const out = [];
  async function walk(entry) {
    if (entry.isFile) { out.push({ file: await new Promise((ok, no) => entry.file(ok, no)), path: entry.fullPath.replace(/^\//, '') }); return; }
    const reader = entry.createReader();
    for (;;) {
      const some = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!some.length) break;
      for (const e of some) await walk(e);
    }
  }
  for (const e of entries) await walk(e);
  return out;
}

/* ---------- Pintar la caja y la clave ---------- */
function itemRow(item) {
  const cut = item.path.lastIndexOf('/');
  const sub = item.bad || (item.info ? 'Sello ' + sealNumber(item.info.id) + (item.info.version < 3 ? ', formato anterior' : '') : cut > 0 ? item.path.slice(0, cut) : '');
  return el('li', null,
    item.info ? Seal.of(item.info.id, 1, 'mini') : icon(item.bad ? 'aviso' : 'fichero'),
    el('div', { class: 'nombre' }, el('span', { text: baseName(item.path).replace(HIDDEN, ''), title: item.path }), sub && el('small', { text: sub })),
    el('span', { class: 'cuanto', text: bytes((mode() === 'abrir' ? item.file : whole(item)).size) }),
    el('button', { type: 'button', class: 'redondo', 'aria-label': 'Quitar ' + baseName(item.path), onclick: () => { S.items = S.items.filter((x) => x !== item); S.given = []; render(); } }, icon('quitar')));
}
function neededToOpen(o) { // la lista de lo que hará falta para abrirlo
  const li = [];
  if (o.items) li.push(el('li', { text: o.items }));
  if (o.mailbox) li.push(el('li', { text: 'El buzón de ' + o.mailbox + ', con su clave' }));
  if (o.key) li.push(el('li', { text: o.keyfile ? 'La clave y el fichero llave' + (o.keyfile === true ? '' : ' «' + o.keyfile + '»') : 'La clave' }));
  if (o.recovery) li.push(el('li', { class: 'o', text: 'O, en su lugar, el código de recuperación' }));
  return li;
}

function render() {
  const m = mode();
  const opening = m === 'abrir';
  const sealed = sealedItems();
  const shown = opening ? sealed : S.items;
  document.body.dataset.modo = m;

  // --- la caja
  const first = opening && sealed[0].info;
  const boxOnly = opening && sealed.every((i) => i.info.mailbox && !i.info.password);
  const wantsBox = opening && sealed.some((i) => i.info.mailbox);
  $('#t-que').textContent = opening ? (sealed.length > 1 ? 'Listos para abrir' : 'Listo para abrir') : S.to ? 'Manda algo a ' + S.to.name : matchMedia('(pointer: coarse)').matches ? 'Escribe, pega o elige algo' : 'Escribe, pega o suelta algo';
  $('#s-que').textContent = opening
    ? (boxOnly ? 'Viene cifrado para un buzón.' : sealed.length > 1 ? 'Son ' + sealed.length + ' cifrados. Se probará la misma clave con todos.' : 'Escribe su clave y verás lo que lleva dentro.')
    : S.to ? 'Escribe un mensaje o añade ficheros. Cipher te dará un fichero cifrado, y ese es el que tienes que enviarle.' : 'Cipher lo cifra. Si ya está cifrado, lo abre.';
  ui.texto.hidden = opening;
  ui.texto.placeholder = S.items.length ? 'Añade una nota si quieres. Irá dentro, también cifrada.' : 'Un mensaje, una contraseña, unas notas…';
  ui.lista.hidden = !shown.length;
  const some = shown.slice(0, 150);
  ui.lista.replaceChildren(...some.map(itemRow), ...(shown.length > some.length ? [el('li', { class: 'ayuda', text: 'y ' + (shown.length - some.length) + ' más' })] : []));
  if (shown.length) ui.hoja.dataset.ficheros = ''; else delete ui.hoja.dataset.ficheros;
  const total = shown.reduce((a, i) => a + (opening ? i.file : whole(i)).size, 0);
  ui.resumen.textContent = S.given.length ? 'Y ' + plural(S.given.length, 'fichero', 'ficheros') + ' de la copia' : shown.length > 1 ? plural(shown.length, 'fichero', 'ficheros') + ', ' + bytes(total) : '';
  ui.vaciar.hidden = isEmpty();
  $('#elegir-carpeta').hidden = opening || !canPickFolder;
  $('#borrar-todo').hidden = !anythingToWipe();

  // --- mezclas
  ui.mezcla.replaceChildren();
  const inText = sealed.length === 1 && sealed[0].original && !/^html?$/.test(extension(sealed[0].path)); // un mensaje dentro de un .txt
  if (sealed.length && !opening) {
    ui.mezcla.append(inText ? 'Uno de los ficheros lleva dentro un mensaje cifrado. ' : sealed.length === 1 ? 'Uno de los ficheros ya está cifrado. ' : sealed.length + ' de los ficheros ya están cifrados. ',
      button(sealed.length === 1 ? 'Abrir solo ese' : 'Abrir solo esos', () => { S.wrap = false; S.onlySealed = true; render(); }, { class: 'b texto' }));
  } else if (opening) {
    ui.mezcla.append(button(inText ? 'Cifrar el fichero entero en vez de abrir el mensaje que lleva' : 'Volver a cifrarlo en vez de abrirlo', () => { S.wrap = true; S.onlySealed = false; render(); }, { class: 'b texto' }));
  }
  ui.mezcla.hidden = !ui.mezcla.childNodes.length;
  ui.reparto.hidden = opening || S.items.length < 2 || hasText() || !!S.to;

  // --- la clave
  $('#t-clave').textContent = opening ? (boxOnly ? 'Tu buzón' : 'Su clave') : S.to ? 'Sin clave' : 'Ponle una clave';
  $('#nota-clave').textContent = opening
    ? (boxOnly ? 'Se abre con el fichero del buzón y su clave.' : first.recovery ? 'También vale el código de recuperación.' : '')
    : S.to ? 'No hace falta: solo ' + S.to.name + ' podrá abrirlo. Ni siquiera tú podrás, así que conserva el original.'
      : 'Solo se podrá abrir con ella. Cipher no la guarda: si la pierdes, nadie puede recuperarlo.';
  $('#nota-clave').hidden = !$('#nota-clave').textContent;
  $('#campo-clave').hidden = !!S.to && !opening;
  $('#l-clave').textContent = boxOnly && !S.mailbox ? 'Clave del buzón' : 'Clave';
  $('#l-clave').classList.toggle('fuera', opening && !boxOnly); // ya lo dice el título
  $('#crear-frase').hidden = opening || !!S.phrase;
  ui.mas.hidden = opening || !!S.to;
  $('#campo-clave').hidden = $('#campo-clave').hidden || (boxOnly && !!S.mailbox);
  renderMailboxNeed(wantsBox);
  renderKeyfileNeed(opening && sealed.some((i) => i.info.keyfile), opening && sealed.some((i) => i.info.keyfile === 'siempre'));
  renderKey();

  // --- a quién va
  ui.para.hidden = !S.to || opening;
  if (S.to && !opening) ui.para.replaceChildren(Seal.of(S.to.id), el('p', null, el('b', { text: 'Para el buzón de ' + S.to.name }), el('small', { text: 'Sello ' + boxNumber(S.to.id) })), button('Quitar', () => { S.to = null; render(); }, { class: 'b texto' }));

  // --- comprobante
  formSeal.set(opening ? first.id : S.nextId, opening ? 1 : 0);
  ui.sello.setAttribute('aria-label', opening ? 'Sello ' + sealNumber(first.id) : 'Sello sin estampar');
  $('#t-sello').textContent = opening ? 'Sello ' + sealNumber(first.id) : 'El sello';
  $('#n-sello').textContent = opening ? 'Es la matrícula de este cifrado, la misma que salió al cifrarlo.' : 'Es como la matrícula de lo que cifres: un dibujo distinto cada vez, para reconocerlo de un vistazo. No dice nada de lo que hay dentro ni hay que guardarlo.';
  $('#hara-falta').replaceChildren(...(opening
    ? neededToOpen({ key: sealed.some((i) => i.info.password), keyfile: sealed.some((i) => i.info.keyfile), mailbox: boxOnly && 'quien lo recibe', recovery: sealed.some((i) => i.info.recovery) })
    : neededToOpen({ items: hasText() && !S.items.length ? 'El mensaje cifrado' : separate() ? 'Los ficheros .enc' : 'El fichero .enc', key: !S.to, keyfile: S.keyfile && S.keyfile.name, mailbox: S.to && S.to.name, recovery: ui.recuperacion.checked })));
  $('#t-tipo').textContent = opening ? 'Con qué está cifrado' : 'Con qué se cifra';
  $('#tipo').replaceChildren(specs(opening ? howOf(first) : { double: ui.maximo.checked, kdf: S.to ? null : C.LEVELS[ui.maximo.checked ? 'maximo' : 'alto'].kdf, mailbox: !!S.to }));
  renderAction();
}

function renderKey() {
  const opening = mode() === 'abrir';
  const key = ui.clave.value;
  const visible = ui.clave.type === 'text';
  const bits = S.phrase && key === S.phrase.text ? S.phrase.bits : keyBits(key);
  ui.frase.hidden = !S.phrase || opening;
  if (S.phrase) { $('#n-palabras').textContent = prefs.words + ' palabras'; $('#frase-entera').textContent = S.phrase.text; }
  ui.medidor.hidden = opening || !key;
  ui.fuerza.hidden = opening || !key;
  if (key && !opening) {
    const v = verdict(bits);
    ui.medidor.dataset.n = v.level;
    ui.medidor.firstElementChild.style.width = Math.min(100, Math.max(4, (bits / 66) * 100)) + '%';
    const edges = key !== key.trim() ? ' Ojo: empieza o termina con un espacio.' : '';
    ui.fuerza.textContent = v.text + edges;
  }
  // Repetirla solo hace falta si se ha escrito a ciegas.
  const again = !opening && !!key && !visible && !S.phrase;
  $('#campo-repite').hidden = !again;
  if (!again) ui.repite.value = '';
  const same = ui.repite.value === key;
  ui.coincide.textContent = !ui.repite.value ? '' : same ? 'Coinciden.' : key.startsWith(ui.repite.value) ? '' : 'No coinciden.';
  ui.coincide.classList.toggle('ojo', !!ui.repite.value && !same);
  const extras = [ui.recuperacion.checked && 'código de recuperación', ui.maximo.checked && 'nivel máximo', S.keyfile && 'fichero llave'].filter(Boolean);
  $('#mas-resumen').textContent = extras.length ? listed(extras) : '';
}

/* Qué falta para poder empezar. Vacío si ya se puede. */
function missing() {
  const opening = mode() === 'abrir';
  if (!S.ready) return 'Comprobando este navegador…';
  if (S.reading) return 'Leyendo el fichero llave…'; // que no se cifre sin él
  if (opening) {
    const list = sealedItems();
    if (list.every((i) => i.info.mailbox && !i.info.password)) {
      if (!S.mailbox && !S.mailboxFile) return 'Falta el fichero del buzón.';
      return S.mailbox || ui.clave.value ? '' : 'Falta la clave del buzón.';
    }
    if (list.every((i) => i.info.keyfile === 'siempre') && !S.keyfile) return 'Falta el fichero llave.';
    return ui.clave.value ? '' : 'Falta la clave.';
  }
  if (isEmpty()) return 'Falta algo que cifrar.';
  if (S.to) return '';
  if (!ui.clave.value) return 'Falta la clave.';
  if (!$('#campo-repite').hidden && ui.repite.value !== ui.clave.value) return ui.repite.value && !ui.clave.value.startsWith(ui.repite.value) ? 'Las dos claves no coinciden.' : 'Falta repetir la clave.';
  return '';
}
function renderAction() {
  const opening = mode() === 'abrir';
  const m = missing();
  ui.accion.disabled = !!m;
  ui.accion.textContent = opening ? 'Abrir' : 'Cifrar';
  ui.falta.textContent = m && !(isEmpty() && !ui.clave.value) ? m : '';
}

function renderKeyfileNeed(show, always) {
  const box = $('#pide-llave');
  box.hidden = !show;
  if (show) {
    box.replaceChildren(el('p', { class: 'ayuda', text: S.keyfile ? 'Fichero llave: ' + S.keyfile.name : always ? 'Se cifró con un fichero llave. Hace falta el mismo fichero, sin ningún cambio.' : 'Se cifró con un fichero llave. Añádelo, salvo que uses el código de recuperación.' }),
      el('div', { class: 'fila' }, button(S.keyfile ? 'Elegir otro' : 'Elegir el fichero llave', () => $('#entrada-llave').click(), { icon: 'llave' })));
  }
  $('#elegir-llave').textContent = S.keyfile ? 'Quitar' : 'Elegir fichero';
  $('#nota-llave').textContent = S.keyfile
    ? 'Se usará «' + S.keyfile.name + '», huella ' + fingerprint(S.keyfile.digest, 6) + '. Guarda una copia intacta: si cambia un solo byte, no se podrá abrir.'
    : 'Además de la clave, hará falta un fichero tuyo, como una foto. Si se pierde o cambia un solo byte, no se podrá abrir.';
}
async function setKeyfile(file) {
  if (!file) return;
  const opening = mode() === 'abrir'; // la terminal admitía cualquiera hasta la 2.7.1
  if (!file.size) { toast('Ese fichero está vacío: no sirve como llave.' + (opening ? ' Si se cifró así, ábrelo con cipher.py.' : '')); return; }
  if (file.size > 5e8) { toast(opening ? 'Ese fichero llave pasa de 500 MB. Ábrelo con cipher.py.' : 'Elige un fichero llave de 500 MB como mucho.'); return; }
  S.reading = file;
  renderAction();
  try {
    const digest = await C.digestOf(file);
    if (S.reading !== file) return; // se ha elegido otro, o se ha empezado de nuevo
    S.keyfile = { name: file.name.replace(HIDDEN, ''), digest };
  } catch (e) { if (S.reading === file) toast(explain(e)); }
  if (S.reading === file) S.reading = null;
  render();
}

/* ---------- Errores junto al botón ---------- */
function showError(e, extra) {
  ui.error.hidden = !e;
  if (!e) return;
  const text = explain(e);
  ui.error.className = 'aviso' + (e.soft ? ' suave' : '');
  ui.error.replaceChildren(el('p', null, el('strong', { text }), extra && extra.text ? ' ' + extra.text : ''), extra && extra.actions ? el('div', { class: 'fila' }, extra.actions) : '');
}
