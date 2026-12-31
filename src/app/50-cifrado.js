/* ---------- Resultado de cifrar ---------- */
const APP_URL = /^https?:$/.test(location.protocol) ? location.origin + location.pathname.replace(/[^/]*$/, '') : 'https://cipher-cifrado.github.io/cipher/';
const MAX_LINK = 6000;
const MAX_ENVELOPE = 5e7;

function secretBox(text, label) { // un secreto tapado, con botones para verlo y copiarlo
  const box = el('div', { class: 'codigo', text: '•'.repeat(12) });
  let on = false;
  const see = button('Ver', () => { on = !on; box.textContent = on ? text : '•'.repeat(12); see.lastChild.textContent = on ? 'Ocultar' : 'Ver'; }, { class: 'b chico', icon: 'ver' });
  return { box, buttons: [see, button('Copiar ' + label, () => copy(text, true), { class: 'b chico', icon: 'copiar' })] };
}
const block = (...kids) => el('div', { class: 'bloque' }, kids);

/* Con qué está cifrado algo, con los nombres de verdad. how: { double, kdf, mailbox }, lo mismo que dice su cabecera. */
const howOf = (info) => ({ double: info.double, kdf: info.kdfs[info.kdfs.length - 1], mailbox: info.mailbox });
function specRows({ double, kdf, mailbox }) {
  const rows = [['Contenido', 'AES-256-GCM' + (double ? ' y, encima, ChaCha20-Poly1305' : '')]];
  if (kdf) rows.push(['Clave', kdf.id === 2 ? 'Argon2id, ' + nf(kdf.p1 / 1024, 0) + ' MiB y ' + plural(kdf.p2, 'pasada', 'pasadas') : 'PBKDF2, ' + nf(kdf.p1, 0) + ' pasadas']);
  if (mailbox) rows.push(['Buzón', 'X25519 y ML-KEM-768']);
  return rows;
}
const specs = (how) => el('dl', { class: 'tipo' }, specRows(how).map(([name, value]) => el('div', null, el('dt', { text: name }), el('dd', { text: value }))));
function openHelp(id) { show('ayuda'); const d = document.getElementById(id); d.open = true; d.scrollIntoView(); }
const howBlock = (title, how) => [el('h3', { class: 't-tipo', text: title }), specs(how), button('Cómo funciona por dentro', () => openHelp('por-dentro'), { class: 'b texto' })];

function receipt(id, needs, note, how, number) { // la columna del sello
  return el('aside', { class: 'comprobante' }, Seal.of(id), el('h3', { class: 'numero', text: number || 'Sello ' + sealNumber(id) }), el('p', { class: 'ayuda', text: note }),
    needs && needs.length ? [el('h3', { class: 'solo-ancho', text: 'Para abrirlo hará falta' }), el('ul', { class: 'falta solo-ancho' }, needs)] : null, how ? howBlock('Con qué está cifrado', how) : null);
}

function renderSealed() {
  const r = S.result;
  const one = r.outputs.length === 1 && r.outputs[0];
  const main = el('div', { class: 'principal resultado' });
  const title = el('div', null, el('h2', { id: 't-resultado', tabindex: '-1', text: 'Cifrado y comprobado' }),
    el('p', { class: 'entrada', text: 'Cipher ha vuelto a abrirlo entero para asegurarse de que no hay ningún error.' + (r.lowered ? ' Este dispositivo tiene poca memoria, así que ha usado algo menos para proteger la clave.' : '') }));
  main.append(title);

  if (r.message) main.append(messageBlock(one));
  else if (one) main.append(fileBlock(one, r));
  else main.append(manyBlock(r));

  if (r.to) {
    main.append(block(el('h3', { text: 'Solo ' + r.to.name + ' puede abrirlo' }), el('p', { text: 'Mándaselo por donde quieras: correo, mensajería, una memoria USB. No hay ninguna clave que contarle.' })));
  } else {
    const s = secretBox(r.key, 'la clave');
    main.append(block(el('h3', { text: 'Guarda también la clave' }),
      el('p', { text: r.phrase ? 'La frase que ha creado Cipher no está en ningún otro sitio. Sin ella no se puede abrir.' : 'Cipher la olvidará al cerrar esta página. Sin ella no se puede abrir.' }),
      s.box, el('div', { class: 'fila' }, s.buttons, button('Imprimir hoja de recuperación', printSheet, { class: 'b chico', icon: 'imprimir' })),
      r.keyfile ? el('p', { class: 'ayuda', text: 'También hará falta el fichero llave «' + r.keyfile.name + '», sin ningún cambio.' }) : null));
    if (r.code) {
      main.append(block(el('h3', { text: 'Tu código de recuperación' }), el('p', { text: 'Apúntalo ahora: no se volverá a mostrar. Abre lo mismo que la clave' + (r.keyfile ? ', y sin el fichero llave.' : '.') }),
        el('div', { class: 'codigo', text: r.code }), button('Copiar el código', () => copy(r.code, true), { class: 'b chico', icon: 'copiar' })));
    }
    if (one && one.blob.size <= MAX_ENVELOPE) {
      main.append(block(el('h3', { text: '¿Es para alguien que no tiene Cipher?' }),
        el('p', { text: 'Mándale un sobre: un solo fichero que se abre con doble clic en cualquier navegador y le pide la clave. No necesita instalar nada ni conexión.' }),
        el('div', { class: 'fila' }, button('Crear un sobre', async () => { saveBlob(await envelopeOf(one), envelopeName(one)); one.saved = true; }, { icon: 'sobre' }),
          ...shareButton(async () => ({ files: [new File([await envelopeOf(one)], envelopeName(one), { type: 'text/html' })] }), { files: [new File(['x'], 'x.html', { type: 'text/html' })] }, one)),
        el('p', { class: 'ayuda', text: 'La clave, por otro camino: si la mandas en el mismo mensaje, no protege nada. En un iPhone es mejor mandar el enlace o usar la web.' })));
    }
  }
  main.append(block(!r.files ? null : el('p', { text: r.files === 1 ? 'El original sigue en tu equipo, sin cifrar. Bórralo tú si ya no lo necesitas.' : 'Los originales siguen en tu equipo, sin cifrar. Bórralos tú si ya no los necesitas.' }),
    button('Cifrar otra cosa', async () => { if (await canLeave()) startOver(); })));

  const needs = neededToOpen({ items: r.message ? 'El mensaje cifrado' : one ? 'El fichero .enc' : 'Los ficheros .enc', key: !r.to, keyfile: r.keyfile && r.keyfile.name, mailbox: r.to && r.to.name, recovery: !!r.code });
  $('#v-resultado').replaceChildren(main, receipt(r.outputs[0].id, needs, one ? 'Es su matrícula, en dibujo. Al abrirlo saldrá la misma. No hay que guardarla.' : 'La matrícula del primero, en dibujo. Cada fichero tiene la suya.', r.how));
  show('resultado');
  focusTitle('t-resultado');
}

function messageBlock(o) {
  const box = el('div', { class: 'mensaje', tabindex: '0', role: 'textbox', 'aria-readonly': 'true', 'aria-label': 'Mensaje cifrado' });
  const row = el('div', { class: 'fila' });
  const b = block(el('h3', { text: 'Tu mensaje, ya cifrado' }), box, row);
  o.blob.arrayBuffer().then((buf) => {
    const raw = new Uint8Array(buf);
    const text = C.armor(raw);
    box.textContent = text;
    const link = APP_URL + '#m=' + C.toBase64Url(raw);
    row.append(button('Copiar mensaje', () => copy(text), { class: 'b principal-b', icon: 'copiar' }));
    if (link.length <= MAX_LINK) {
      row.append(button('Copiar enlace', () => copy(link), { icon: 'enlace' }));
      if (link.length <= 1900) row.append(button('Código QR', () => showQR(link), { icon: 'qr' }));
      b.append(el('p', { class: 'ayuda', text: 'El enlace lleva el mensaje cifrado dentro y abre la web de Cipher, que pide la clave. Esa parte del enlace no se envía a ningún servidor.' }));
    }
    row.append(...shareButton(() => ({ text }), { text }), button('Guardar como fichero', () => saveBlob(o.blob, 'mensaje.enc'), { icon: 'guardar' }));
  });
  return b;
}

function nameField(value) {
  const input = el('input', { type: 'text', id: 'nombre-salida', spellcheck: 'false', autocomplete: 'off' });
  input.value = value;
  return { input, field: el('div', { class: 'todo' }, el('label', { for: 'nombre-salida', text: 'Nombre' }), el('div', { class: 'con-sufijo' }, input, el('span', { text: '.enc' }))) };
}
function fileBlock(o, r) {
  if (r.onDisk) return block(el('h3', { text: 'Ya está guardado' }), el('p', { text: 'El fichero cifrado está donde elegiste. Ocupa ' + bytes(o.blob.size) + '.' }));
  const n = nameField(o.name);
  const name = () => safePart(n.input.value.replace(/\.enc$/i, '')) + '.enc';
  const b = block(el('h3', { text: 'Guarda el fichero cifrado' }), n.field,
    el('p', { class: 'ayuda', text: 'El nombre se ve aunque el contenido esté cifrado. Cámbialo si da pistas; al abrirlo saldrán los nombres originales.' }),
    el('div', { class: 'fila' }, button('Guardar (' + bytes(o.blob.size) + ')', () => { saveBlob(o.blob, name()); o.saved = true; }, { class: 'b principal-b', icon: 'guardar' }),
      ...shareButton(() => ({ files: [new File([o.blob], name(), { type: o.blob.type })] }), { files: [new File(['x'], 'x.enc', { type: o.blob.type })] }, o)));
  onEnter([n.input], () => $('.principal-b', b).click());
  return b;
}
function manyBlock(r) {
  const files = r.outputs.map((o) => ({ blob: o.blob, name: o.name + '.enc' }));
  const all = async (folder) => {
    try {
      const names = uniqueNames(files.map((f) => f.name));
      if (folder) {
        const dir = await showDirectoryPicker({ id: 'cipher', mode: 'readwrite' }).catch(() => null);
        if (!dir) return;
        for (const [i, f] of files.entries()) { const s = new FileSink(await dir.getFileHandle(names[i], { create: true })); s.w = await s.handle.createWritable(); await s.w.write(f.blob); await s.finish(); }
        toast('Guardados en la carpeta.');
      } else {
        const zip = new Zip();
        for (const [i, f] of files.entries()) { zip.begin(names[i]); await zip.write(new Uint8Array(await f.blob.arrayBuffer())); await zip.end(); }
        saveBlob(zip.finish(), 'cifrados.zip');
      }
      for (const o of r.outputs) o.saved = true;
    } catch (e) { toast(explain(e)); }
  };
  return block(el('h3', { text: 'Guarda los ' + r.outputs.length + ' ficheros cifrados' }),
    el('ul', { class: 'lista' }, r.outputs.map((o) => el('li', null, Seal.of(o.id, 1, 'mini'), el('div', { class: 'nombre' }, el('span', { text: o.name + '.enc' }), el('small', { text: 'Sello ' + sealNumber(o.id) })), el('span', { class: 'cuanto', text: bytes(o.blob.size) }),
      el('button', { type: 'button', class: 'redondo', 'aria-label': 'Guardar ' + o.name + '.enc', onclick: () => { saveBlob(o.blob, o.name + '.enc'); o.saved = true; } }, icon('guardar'))))),
    el('div', { class: 'fila' }, window.showDirectoryPicker ? button('Guardarlos en una carpeta', () => all(true), { class: 'b principal-b', icon: 'carpeta' }) : null,
      button('Descargarlos juntos (.zip)', () => all(false), { class: window.showDirectoryPicker ? 'b' : 'b principal-b', icon: 'guardar' })));
}
/* El menú de compartir del sistema: WhatsApp, correo… Solo aparece donde existe y admite ese tipo de contenido
 * (sample es una muestra para preguntarlo; Chrome, por ejemplo, no comparte ficheros .enc pero sí .html). */
function shareButton(make, sample, output) {
  try { if (!navigator.share || !navigator.canShare(sample)) return []; } catch (e) { return []; }
  return [button('Compartir', async () => {
    try { await navigator.share(await make()); if (output) output.saved = true; } catch (e) { if (e.name !== 'AbortError') toast('No se ha podido compartir desde aquí.'); }
  }, { icon: 'compartir' })];
}
