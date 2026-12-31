/* ---------- Buzones ----------
 * Un buzón es un par de llaves. La pública va en un enlace que se reparte: con ella cualquiera cifra. La privada
 * está en un fichero .enc protegido con su clave: solo con ella se abre. Mezcla X25519 y ML-KEM-768, así que
 * habría que romper las dos, y la segunda resiste a los ordenadores cuánticos. */
const BOXES = 'cipher.buzones';
const savedBoxes = () => { try { return JSON.parse(localStorage.getItem(BOXES)) || []; } catch (e) { return []; } }; // [{ name, id, data }]: cifrados
function saveBoxes(list) { try { localStorage.setItem(BOXES, JSON.stringify(list)); return true; } catch (e) { return false; } }
const boxLink = (b) => APP_URL + '#para=' + C.toBase64Url(C.mailboxCard(b.publicKey, b.name));
async function boxId(publicKey) { return (await C.sha256(publicKey)).slice(0, 16); }

/* Descifra la llave privada de un buzón. */
async function unlockMailbox(source, key, task) {
  const item = { file: source, info: await C.inspect(source) };
  const m = task.motor();
  const cache = new Map();
  try {
    const p = await openWith(m, item, { key }, cache, task, (ms) => progress.key(ms));
    const i = p.entries.findIndex((e) => e.kind === 'mailbox');
    if (i < 0) throw new C.CipherError('BAD_MAILBOX');
    const raw = new Uint8Array(await (await entryBlob(m, p.sid, i)).arrayBuffer());
    const seed = raw.slice(0, 32);
    const publicKey = C.mailboxPublicKey(seed);
    S.mailbox = { name: new TextDecoder().decode(raw.subarray(32)), seed, publicKey, id: await boxId(publicKey), source };
    C.wipe(raw);
  } finally { m.close(); for (const x of cache.values()) C.wipe(x); }
}
async function adoptMailbox(p) { // han abierto directamente el fichero de un buzón
  const raw = new Uint8Array(await (await entryBlob(S.session.motor, p.sid, 0)).arrayBuffer());
  const seed = raw.slice(0, 32);
  const publicKey = C.mailboxPublicKey(seed);
  S.mailbox = { name: new TextDecoder().decode(raw.subarray(32)), seed, publicKey, id: await boxId(publicKey), source: p.item.file };
  closeSession();
  clearForm();
  render();
  show('buzon');
  renderBoxes();
}

/* En «abrir», cuando hace falta un buzón. */
function renderMailboxNeed(show) {
  const box = $('#necesita-buzon');
  box.hidden = !show;
  if (!show) return;
  const saved = savedBoxes();
  if (S.mailbox) {
    box.replaceChildren(el('div', { class: 'para' }, Seal.of(S.mailbox.id), el('p', null, el('b', { text: 'Con el buzón de ' + S.mailbox.name })), button('Otro', () => { S.mailbox = null; S.mailboxFile = null; render(); }, { class: 'b texto' })));
    return;
  }
  box.replaceChildren(
    ...(saved.length ? [el('fieldset', { class: 'opciones' }, el('legend', { class: 'fuera', text: 'Buzón' }), saved.map((b) => {
      const radio = el('input', { type: 'radio', name: 'cual-buzon' });
      radio.checked = S.mailboxName === b.id;
      radio.onchange = () => { S.mailboxFile = new Blob([C.fromBase64(b.data)]); S.mailboxName = b.id; renderAction(); };
      return el('label', null, radio, el('span', { text: 'Buzón de ' + b.name }));
    }))] : []),
    S.mailboxFile && !S.mailboxName ? el('p', { class: 'ayuda', text: 'Fichero del buzón: ' + (S.mailboxFile.name || '') }) : '',
    el('div', { class: 'fila' }, button(S.mailboxFile && !S.mailboxName ? 'Elegir otro' : saved.length ? 'Otro buzón' : 'Elegir el fichero del buzón', () => $('#entrada-buzon').click(), { icon: 'sobre' })));
}

/* ---------- La pantalla «Buzón» ---------- */
function renderBoxes() {
  const saved = savedBoxes();
  const main = el('div', { class: 'principal resultado' });
  if (S.mailbox) {
    const b = S.mailbox;
    const link = boxLink(b);
    const kept = saved.some((x) => x.id === C.hex(b.id));
    const remember = el('input', { type: 'checkbox', role: 'switch' });
    remember.checked = kept;
    remember.onchange = async () => {
      const others = savedBoxes().filter((x) => x.id !== C.hex(b.id));
      if (remember.checked) others.push({ name: b.name, id: C.hex(b.id), data: C.toBase64(new Uint8Array(await b.source.arrayBuffer())) });
      if (!saveBoxes(others)) { remember.checked = false; toast('Este navegador no deja guardar datos.'); }
    };
    main.append(el('div', null, el('h2', { id: 't-buzon', tabindex: '-1', text: 'Buzón de ' + b.name }), el('p', { class: 'entrada', text: 'Lo que otros cifren con tu enlace solo lo abrirás tú.' })));
    if (b.fresh) {
      main.append(block(el('h3', { text: b.saved ? 'El fichero del buzón' : 'Primero, guarda su fichero' }), el('p', { text: 'Es la única llave del buzón. Si lo pierdes, o si olvidas su clave, no podrás abrir nada de lo que te manden.' }),
        button(b.saved ? 'Guardarlo otra vez' : 'Guardar el fichero del buzón', () => { saveBlob(b.source, 'Buzón de ' + b.name + '.enc'); if (!b.saved) { b.saved = true; renderBoxes(); } }, { class: b.saved ? 'b' : 'b principal-b', icon: 'guardar' }),
        b.code ? el('p', { text: 'Y este es su código de recuperación. Apúntalo, no se volverá a mostrar:' }) : null, b.code ? el('div', { class: 'codigo', text: b.code }) : null));
    }
    const mail = 'Para mandarme algo cifrado, abre este enlace, elige lo que sea y mándame el fichero que te dé. No hace falta ninguna clave:\n\n' + link;
    if (b.fresh && !b.saved) main.append(block(el('p', { class: 'ayuda', text: 'En cuanto lo guardes, aquí tendrás el enlace para repartir.' })));
    else main.append(block(el('h3', { text: 'Reparte tu enlace' }), el('p', { text: 'Se puede publicar sin miedo: sirve para cifrar, no para abrir. Quien lo use verá este mismo sello; si lo compara contigo, sabrá que nadie se lo ha cambiado.' }),
      el('div', { class: 'mensaje', tabindex: '0', text: link }), el('div', { class: 'fila' }, button('Copiar enlace', () => copy(link), { class: 'b principal-b', icon: 'enlace' }), button('Copiar con instrucciones', () => copy(mail), { icon: 'copiar' }), ...shareButton(() => ({ text: mail }), { text: mail }))),
    block(el('label', { class: 'palanca' }, remember, el('span', { class: 'riel' }), el('b', { text: 'Recordarlo en este navegador' })), el('p', { class: 'ayuda', text: 'Se guarda cifrado. Seguirá pidiendo su clave cada vez.' }),
      el('div', { class: 'fila' }, button('Cerrar este buzón', () => { C.wipe(b.seed); S.mailbox = null; S.mailboxFile = null; S.mailboxName = ''; renderBoxes(); render(); }))));
    $('#v-buzon').replaceChildren(main, receipt(b.id, null, 'El sello de tu buzón.', null, boxNumber(b.id)));
    return;
  }

  main.append(el('div', null, el('h2', { id: 't-buzon', tabindex: '-1', text: 'Un buzón para recibir' }),
    el('p', { class: 'entrada', text: 'Sirve para que otras personas te manden cosas cifradas sin tener que acordar una clave. Como en un buzón de la calle, cualquiera puede echar algo; solo tú lo abres. Para guardar tus propias cosas no hace falta.' })),
  block(el('h3', { text: 'Por ejemplo, con tu gestoría' }), el('ol', { class: 'pasos' }, ['Creas tu buzón, y Cipher te da un enlace.', 'Se lo mandas a la gestoría por correo. No es secreto.', 'Ellos abren el enlace, eligen el documento y te devuelven el fichero cifrado que les sale.', 'Lo abres con el fichero de tu buzón y su clave. Nadie más puede.'].map((t) => el('li', { text: t })))));
  if (saved.length) {
    main.append(block(el('h3', { text: 'En este navegador' }), el('ul', { class: 'lista' }, saved.map((b) => el('li', null, Seal.of(C.unhex(b.id), 1, 'mini'), el('div', { class: 'nombre' }, el('span', { text: 'Buzón de ' + b.name })),
      button('Abrir', () => askMailbox(new Blob([C.fromBase64(b.data)]), b.name), { class: 'b chico' }),
      el('button', { type: 'button', class: 'redondo', 'aria-label': 'Olvidar el buzón de ' + b.name, title: 'Olvidarlo en este navegador', onclick: async () => {
        const v = await ask('¿Olvidar el buzón de ' + b.name + '?', [el('p', { text: 'Se quitará de este navegador. Si no tienes guardado su fichero, perderás todo lo que te hayan mandado.' })], [{ label: 'Guardar antes el fichero', value: 'guardar', main: true }, { label: 'Olvidarlo', value: 'quitar' }, { label: 'Dejarlo', value: null }]);
        if (v === 'guardar') saveBlob(new Blob([C.fromBase64(b.data)]), 'Buzón de ' + b.name + '.enc');
        if (v === 'quitar') { saveBoxes(savedBoxes().filter((x) => x.id !== b.id)); renderBoxes(); }
      } }, icon('quitar')))))));
  }
  const name = el('input', { type: 'text', id: 'nombre-buzon', maxlength: '40', autocomplete: 'off', spellcheck: 'false' });
  const fields = keyFields('clave-buzon', 'Clave para abrirlo');
  const create = () => {
    const clean = name.value.replace(HIDDEN, '').trim();
    $('#falta-nombre').textContent = clean ? '' : 'Falta tu nombre.';
    if (!clean) name.focus(); else if (fields.valid()) createMailbox(clean, fields.key, fields.recovery);
  };
  const form = el('form', { class: 'bloque', novalidate: true, onsubmit: (e) => e.preventDefault() }, el('h3', { text: 'Crear mi buzón' }),
  el('div', { class: 'todo' }, el('label', { for: 'nombre-buzon', text: 'Tu nombre, como lo verán los demás' }), el('div', { class: 'campo' }, name)), el('p', { class: 'ayuda ojo', id: 'falta-nombre', 'aria-live': 'polite' }),
  ...fields.nodes, button('Crear el buzón', create, { class: 'b principal-b' }));
  onEnter([name, ...fields.inputs], create);
  main.append(form, block(el('h3', { text: '¿Ya tienes uno?' }), button('Abrir el fichero de mi buzón', () => { S.pickingBox = true; $('#entrada-buzon').click(); }, { icon: 'sobre' })));
  $('#v-buzon').replaceChildren(main, el('aside', { class: 'comprobante solo-ancho' }, Seal.of(S.nextId, 0), el('p', { class: 'ayuda', text: 'Tu buzón tendrá su propio sello, para que quien te escriba compruebe que es el tuyo.' })));
}

async function createMailbox(name, key, recovery) {
  const task = startTask();
  const box = C.newMailbox();
  const id = await boxId(box.publicKey);
  try {
    progress.start(id, stretchTime(C.LEVELS.alto.kdf), 0);
    const { locks, code } = await makeLocks(key, recovery, C.LEVELS.alto, task);
    const m = task.motor();
    const sink = new MemorySink();
    await m.call('create', { entries: [{ kind: 'mailbox', data: C.concat(box.seed, te.encode(name)) }], locks, suite: 1, created: Date.now(), id }, { chunk: (c) => sink.write(c) });
    const source = await sink.finish();
    await m.call('check', { source });
    m.close();
    S.mailbox = { name, seed: box.seed, publicKey: box.publicKey, id, source, fresh: true, code };
    endTask();
    show('buzon');
    renderBoxes();
    focusTitle('t-buzon');
  } catch (e) {
    task.cancel();
    endTask();
    show('buzon');
    if (e.code !== 'ABORTED') toast(explain(e));
  }
}
async function askMailbox(source, name) {
  const key = el('input', { type: 'password', id: 'pide-buzon', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  onEnter([key], () => $('#ventana .principal-b').click());
  const v = await ask('Buzón de ' + (name || 'este fichero'), [el('div', null, el('label', { for: 'pide-buzon', text: 'Su clave, o el código de recuperación' }), el('div', { class: 'campo' }, key))], [{ label: 'Abrir', value: 'ok', main: true }, { label: 'Cancelar', value: null }]);
  if (v !== 'ok' || !key.value) return;
  const task = startTask();
  try {
    progress.start(S.nextId, stretchTime(C.LEVELS.alto.kdf), 0);
    await unlockMailbox(source, key.value, task);
    endTask();
    show('buzon');
    renderBoxes();
    focusTitle('t-buzon');
  } catch (e) {
    task.cancel();
    endTask();
    show('buzon');
    renderBoxes();
    if (e.code !== 'ABORTED') toast(e.code === 'BAD_MAILBOX' ? 'Ese fichero no es de un buzón.' : explain(e));
  }
}
async function setRecipient(card) {
  const c = C.readMailboxCard(card);
  if (!c) { toast('Ese enlace de buzón está incompleto. Pide que te lo manden otra vez.'); return; }
  S.to = { name: c.name.replace(HIDDEN, '').trim() || 'alguien sin nombre', publicKey: c.publicKey, id: await boxId(c.publicKey) };
  show('inicio');
  render();
}
