/* ---------- Código QR ---------- */
function drawQR(cv, text) {
  const m = CipherVendor.qr(text, { ecc: 'low' });
  const scale = Math.max(4, Math.floor(1000 / m.length));
  cv.width = cv.height = m.length * scale;
  const x = cv.getContext('2d');
  x.fillStyle = '#fff';
  x.fillRect(0, 0, cv.width, cv.height);
  x.fillStyle = '#000';
  m.forEach((line, j) => line.forEach((on, i) => { if (on) x.fillRect(i * scale, j * scale, scale, scale); }));
}
function showQR(link) {
  const cv = el('canvas', { class: 'qr', role: 'img', 'aria-label': 'Código QR con el enlace del mensaje cifrado' });
  drawQR(cv, link);
  ask('Código QR', [cv, el('p', { text: 'Apunta con la cámara de otro móvil: se abrirá Cipher con el mensaje cargado, a falta de la clave.' })], [{ label: 'Hecho', value: null, main: true }]);
}

/* ---------- Sobres ----------
 * Un HTML con el contenido cifrado, el motor y una pantalla mínima para escribir la clave. Se monta aquí, con las
 * mismas piezas de esta página, y lleva su propia política de seguridad: tampoco puede conectarse a nada. */
async function envelopeOf(o) {
  const text = (id) => document.getElementById(id).textContent;
  const font = /base64,([A-Za-z0-9+/=]+)/.exec($('style').textContent)[1]; // la misma letra que usa esta página
  const template = JSON.parse(text('sobre-plantilla')).replace('%%fuente%%', font);
  const head = template.slice(0, template.indexOf('%%CONTENIDO%%'));
  const tail = template.slice(head.length + '%%CONTENIDO%%'.length);
  const parts = [head];
  const step = 3 * 262144; // múltiplo de 3: el Base64 de los trozos se puede juntar
  for (let i = 0; i < o.blob.size; i += step) parts.push(C.toBase64(new Uint8Array(await o.blob.slice(i, i + step).arrayBuffer())));
  parts.push(tail.replace(/%%([a-z-]+)%%/g, (_, id) => text(id)));
  return new Blob(parts, { type: 'text/html' });
}
function envelopeName(o) {
  const field = $('#nombre-salida');
  return safePart(field ? field.value.replace(/\.enc$/i, '') : o.name).replace(/\.[a-z0-9]{1,5}$/i, '') + ' (sobre).html';
}
/* Al revés: lo que lleva dentro un sobre, por si alguien lo suelta en la aplicación. */
function envelopeContent(html) {
  const m = /id="contenido">([A-Za-z0-9+/=\s]+)<\/s/.exec(html);
  return m ? C.fromBase64(m[1]) : null;
}

/* ---------- Hoja de recuperación ---------- */
function printSheet() {
  const r = S.result;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1200;
  const x = cv.getContext('2d');
  for (const l of sealLayers(r.outputs[0].id, 1200, NATURAL)) x.drawImage(l, 0, 0);
  const field = $('#nombre-salida');
  const names = r.folder ? 'Carpeta «' + r.outputs[0].name + '»' : r.message ? 'Mensaje cifrado' : r.outputs.length === 1 ? (field ? safePart(field.value) : r.outputs[0].name) + '.enc' : r.outputs.length + ' ficheros .enc';
  const [[, content], [, lock]] = specRows(r.how);
  const data = (title, value, note) => el('section', null, el('h2', { text: title }), el('p', { class: 'dato', text: value }), note ? el('p', { text: note }) : null);
  $('#hoja-impresa').replaceChildren(
    el('header', null, el('div', null, el('h1', { text: 'Hoja de recuperación' }), el('p', { text: names }), el('p', { text: 'Cifrado el ' + dateTime(r.when) }), el('p', { text: 'Sello ' + r.outputs.map((o) => sealNumber(o.id)).slice(0, 6).join(', ') + (r.outputs.length > 6 ? '…' : '') }), el('p', { text: 'Cifrado con ' + content + '. La clave se protege con ' + lock + '.' })),
      el('img', { src: cv.toDataURL('image/png'), alt: '' })),
    data('Clave', r.key, r.phrase ? 'En minúsculas, sin tildes y con los guiones.' : 'Cuentan las mayúsculas, los guiones y los espacios.'),
    ...(r.code ? [data('Código de recuperación', r.code, 'Sirve en lugar de la clave' + (r.keyfile ? ' y sin necesidad del fichero llave.' : '.'))] : []),
    ...(r.keyfile ? [data('Fichero llave', r.keyfile.name, 'Huella ' + fingerprint(r.keyfile.digest, 8) + '. Tiene que ser el mismo fichero, sin ningún cambio.')] : []),
    el('section', null, el('h2', { text: r.folder ? 'Dónde está la copia' : 'Dónde está guardado el fichero cifrado' }), el('div', { class: 'linea' }), el('div', { class: 'linea' })),
    el('section', null, el('h2', { text: 'Cómo abrirlo' }), el('ol', null,
      el('li', { text: 'Abre Cipher: https://cipher-cifrado.github.io/cipher/ o el fichero cipher.html que tengas guardado.' }),
      el('li', { text: r.folder ? 'En «Copias», pulsa «Abrir una copia», elige la carpeta y escribe la clave. Hace falta Chrome o Edge en un ordenador.' : r.message ? 'Pega el mensaje cifrado y escribe la clave.' : 'Suelta el fichero .enc y escribe la clave.' }),
      el('li', null, 'Si algún día no funcionara la web, sirve cipher.py, del mismo sitio: ', el('code', { text: 'pip install cryptography' }), ' y ', el('code', { text: 'python cipher.py ' + (r.folder ? 'decrypt CARPETA -o salida' : r.message ? 'text-decrypt' : 'decrypt fichero.enc') }), '.'))),
    el('p', { text: 'Quien tenga esta hoja y el fichero puede abrirlo. Guárdala en un sitio seguro y lejos del equipo donde esté el fichero.' }));
  const img = $('#hoja-impresa img');
  const go = () => print();
  if (img.complete) go(); else img.onload = go;
}
addEventListener('afterprint', () => $('#hoja-impresa').replaceChildren());
