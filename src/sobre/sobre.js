/* ---------- La pantalla de un sobre ---------- */
(async () => {
  const probed = probeWorkers();
  const say = (text, soft) => { const m = $('#mensaje'); m.textContent = text; if (soft) m.dataset.suave = ''; else delete m.dataset.suave; };
  const bytesIn = C.fromBase64($('#contenido').textContent);
  const seal = new Seal($('#sello'));
  let item;
  try { item = { file: new Blob([bytesIn]), info: await C.inspect(bytesIn) }; } catch (e) { say(e.message); $('#abrir').disabled = true; return; }
  seal.set(item.info.id, 1);
  $('#numero').textContent = 'Sello ' + sealNumber(item.info.id);
  $('#sello').setAttribute('aria-label', 'Sello ' + sealNumber(item.info.id));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => seal.repaint());
  $('#con-llave').hidden = !item.info.keyfile;
  if (item.info.recovery) $('#l-clave').textContent = 'Clave, o código de recuperación';
  $('#ver').onclick = () => { const k = $('#clave'); const on = k.type === 'password'; k.type = on ? 'text' : 'password'; $('#ver').textContent = on ? 'Ocultar' : 'Ver'; k.focus(); };
  let keyfile = null;
  $('#elegir-llave').onclick = () => $('#llave').click();
  $('#llave').onchange = async (e) => { const f = e.target.files[0]; if (f) { keyfile = await C.sha256(new Uint8Array(await f.arrayBuffer())); $('#elegir-llave').textContent = f.name; } };

  $('#cerrado').onsubmit = (e) => e.preventDefault();
  $('#abrir').onclick = open;
  onEnter([$('#clave')], open);
  async function open() {
    if ($('#abrir').disabled) return;
    const key = $('#clave').value;
    if (!key) { say('Escribe la clave.'); return; }
    $('#abrir').disabled = true;
    say('Comprobando la clave. Tarda un poco a propósito…', true);
    await probed;
    const task = new Task();
    const motor = task.motor();
    try {
      const p = await openWith(motor, item, { key, keyfile }, new Map(), task, () => {});
      await motor.call('verify', { sid: p.sid });
      say('');
      $('#cerrado').hidden = true;
      await showContent(motor, p);
    } catch (err) {
      task.cancel();
      say(explain(err) + (err.code === 'BAD_KEY' ? ' Revisa mayúsculas y espacios.' : ''));
      $('#clave').focus();
    } finally { $('#abrir').disabled = false; }
  }

  async function showContent(motor, p) {
    const out = $('#abierto');
    out.hidden = false;
    out.append(el('h1', { text: 'Abierto', tabindex: '-1' }), el('p', { text: 'Está entero y nadie lo ha modificado.' + (p.created ? ' Se cifró el ' + dateTime(p.created) + '.' : '') }));
    const files = [];
    for (const [index, e] of p.entries.entries()) {
      if (e.kind === 'note') {
        const text = await (await entryBlob(motor, p.sid, index)).text();
        out.append(el('div', { class: 'nota', tabindex: '0', text }), button('Copiar', () => copy(text)));
      } else if (!e.kind) files.push({ sid: p.sid, index, name: e.name.replace(HIDDEN, ''), size: e.size, mtime: e.mtime });
    }
    if (files.length) {
      out.append(el('ul', null, files.map((f) => {
        const pv = previewKind(f.name, f.size);
        const li = el('li', null, el('div', null, el('b', { text: f.name }), el('span', { text: bytes(f.size) }),
          pv && pv.kind !== 'pdf' && pv.kind !== 'texto' ? button('Ver', async (ev) => {
            ev.currentTarget.remove();
            const src = blobURL(await entryBlob(motor, f.sid, f.index, pv.type));
            li.append(pv.kind === 'imagen' ? el('img', { src, alt: f.name }) : el(pv.kind, { src, controls: true }));
          }) : null,
          button('Guardar', async () => saveBlob(await entryBlob(motor, f.sid, f.index), baseName(f.name)))));
        if (PROGRAMS.has(extension(f.name))) li.append(el('span', { text: 'Puede ejecutar programas. Ábrelo solo si te fías de quien lo manda.' }));
        return li;
      })));
      if (files.length > 1) out.append(button('Descargar todo (.zip)', () => saveMany(motor, files, null, 'sobre').catch((e) => toast(explain(e))), { class: 'principal' }));
      out.append(el('p', { class: 'ayuda', text: 'Lo que guardes quedará en tu equipo sin cifrar.' }));
    }
    out.firstElementChild.focus({ preventScroll: true });
  }
})();
