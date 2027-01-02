/* ---------- Empezar de cero y borrar ---------- */
const inUse = () => !isEmpty() || !!ui.clave.value || !!S.keyfile || !!S.result || !!S.session || !!S.mailbox || !!S.to;
const anythingToWipe = () => inUse() || !!S.copy;
const unsaved = () => !!S.result && !S.result.message && S.result.outputs.some((o) => !o.saved);
async function canLeave() { // antes de cerrar un resultado sin guardar
  return !unsaved() || await ask('Aún no has guardado lo que acabas de cifrar', [el('p', { text: 'Si sigues, tendrás que cifrarlo otra vez.' })], [{ label: 'Volver', value: false, main: true }, { label: 'Seguir sin guardarlo', value: true }]) === true;
}
/* Un aviso que se queda arriba hasta que se hace algo. */
function note(text) {
  $('#nota').hidden = !text;
  $('#nota').replaceChildren(text ? el('div', { class: 'aviso suave' }, el('p', { text })) : '');
}
function closeSession() {
  if (S.session) { if (S.session.browser) dropThumbs(S.session.browser); S.session.motor.close(); S.session = null; }
  S.result = null;
  $('#v-resultado').replaceChildren();
  for (const d of $$('dialog[open]')) d.close();
}
function clearForm() {
  S.items = [];
  S.given = [];
  S.wrap = S.onlySealed = false;
  S.phrase = null;
  S.name = '';
  S.keyfile = null;
  S.reading = null;
  S.to = null;
  S.mailboxFile = null;
  S.mailboxName = '';
  ui.texto.value = ui.clave.value = ui.repite.value = '';
  ui.recuperacion.checked = ui.maximo.checked = false;
  ui.mas.open = false;
  setKeyVisible(false);
  showError(null);
}
function startOver(message) {
  closeSession();
  clearForm();
  for (const u of urls) URL.revokeObjectURL(u);
  urls.clear();
  show('inicio');
  render();
  if (message) toast(message);
}
function wipeAll(message) {
  if (S.task) S.task.cancel();
  if (S.mailbox) { C.wipe(S.mailbox.seed); S.mailbox = null; }
  closeCopy();
  startOver(message);
  renderBoxes();
  renderCopies();
}

/* ---------- Borrar la pantalla si no hay nadie ---------- */
let lastTouch = Date.now();
let warned = false;
function touched() {
  lastTouch = Date.now();
  if (warned) { warned = false; hideToast(); }
}
for (const ev of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']) addEventListener(ev, () => { touched(); if (!$('#nota').hidden) note(''); }, { passive: true, capture: true });
addEventListener('pointermove', () => { if (warned) touched(); }, { passive: true });
function leaveAlone() { // una copia que está vigilando su carpeta sigue, pero sin enseñar lo que hay
  const view = current;
  const s = S.copy && S.copy.watch ? S.copy : null;
  if (s) { Object.assign(s, { veiled: true, key: '', code: '' }); dropThumbs(s); S.copy = null; }
  wipeAll();
  if (s) { S.copy = s; watchTitle(); render(); renderCopy(); if (view === 'copias') { show('copias'); return; } } // ahí ya se explica
  note('Cipher ha borrado la pantalla a las ' + new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) + ', porque llevabas ' + (prefs.lock === 30 ? 'media hora' : prefs.lock + ' minutos') + ' sin tocar nada. El tiempo se cambia en Ajustes.');
}
setInterval(() => {
  if (!prefs.lock || S.task || !(inUse() || (S.copy && !S.copy.veiled))) return;
  if ($$('video, audio').some((m) => !m.paused)) { lastTouch = Date.now(); return; } // está viendo algo
  const left = lastTouch + prefs.lock * 60000 - Date.now();
  if (left <= 0) { warned = false; hideToast(); leaveAlone(); } else if (left <= 60000 && !warned) { warned = true; toast('En un minuto Cipher borrará la pantalla. Mueve el ratón o toca algo si sigues aquí.', left); }
}, 5000);

/* ---------- Lo que hace cada cosa ---------- */
$('.menu').addEventListener('click', (e) => {
  const v = e.target.closest('[data-vista]');
  if (!v) return;
  if (v.dataset.vista === 'inicio') show(S.result || S.session ? 'resultado' : 'inicio');
  else { if (v.dataset.vista === 'buzon') renderBoxes(); if (v.dataset.vista === 'copias') renderCopies(); show(v.dataset.vista); }
});
$('#borrar-todo').onclick = () => wipeAll('Borrado: ni textos, ni claves, ni ficheros.');
$('#lampara').onclick = (e) => setTheme(isUV() ? 'claro' : 'uv', e.currentTarget);
darkMedia.addEventListener('change', () => { if (!prefs.theme) paintTheme(); });

ui.texto.addEventListener('input', () => {
  const v = ui.texto.value;
  const link = /#para=([A-Za-z0-9_-]{1600,})/.exec(v);
  if (link) { ui.texto.value = ''; setRecipient(C.fromBase64(link[1])); return; }
  const b = C.findMessage(v);
  if (b) { ui.texto.value = ''; addMessage(b); return; }
  render();
});
const pick = (input, add) => { input.onchange = () => { const f = [...input.files]; input.value = ''; if (f.length) add(f); }; };
$('#elegir-ficheros').onclick = () => $('#entrada-ficheros').click();
$('#elegir-carpeta').onclick = () => $('#entrada-carpeta').click();
pick($('#entrada-ficheros'), (f) => addFiles(f.map((file) => ({ file }))));
pick($('#entrada-carpeta'), (f) => addFiles(f.map((file) => ({ file, path: file.webkitRelativePath }))));
pick($('#entrada-llave'), (f) => setKeyfile(f[0]));
pick($('#entrada-copia'), (f) => receivePicked(f.map((file) => ({ file, path: file.name }))));
pick($('#entrada-copia-carpeta'), (f) => receivePicked(f.map((file) => ({ file, path: file.webkitRelativePath || file.name }))));
for (const i of $$('#entrada-copia, #entrada-copia-carpeta')) i.oncancel = () => { receiver = null; };
pick($('#entrada-buzon'), (f) => { if (S.pickingBox) { S.pickingBox = false; askMailbox(f[0], f[0].name.replace(/^Buzón de |\.enc$/g, '')); } else { S.mailboxFile = f[0]; S.mailboxName = ''; render(); } });
ui.vaciar.onclick = () => { S.items = []; S.given = []; ui.texto.value = ''; S.wrap = S.onlySealed = false; showError(null); render(); };
ui.reparto.onchange = () => render();

let drag = 0;
const carriesFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', (e) => { if (carriesFiles(e)) { drag++; ui.hoja.dataset.encima = ''; } });
addEventListener('dragleave', (e) => { if (carriesFiles(e) && --drag <= 0) { drag = 0; delete ui.hoja.dataset.encima; } });
addEventListener('dragover', (e) => { if (carriesFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = S.task ? 'none' : 'copy'; } });
addEventListener('drop', async (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  drag = 0;
  delete ui.hoja.dataset.encima;
  if (S.task || $('dialog[open]')) return;
  const list = await fromDrop(e.dataTransfer);
  if (list.length) receive(list);
});
/* Ficheros que llegan de fuera, esté lo que esté en pantalla. */
async function receive(list) {
  if (S.task) { toast('Espera a que termine lo que está en marcha y vuelve a abrirlo.'); return; }
  if (current !== 'inicio') { if (!(await canLeave())) return; startOver(); }
  addFiles(list);
}
addEventListener('paste', (e) => { // ficheros copiados en el explorador o capturas de pantalla
  const f = [...(e.clipboardData ? e.clipboardData.files : [])];
  if (!f.length || current !== 'inicio' || $('dialog[open]')) return;
  e.preventDefault();
  addFiles(f.map((file) => ({ file })));
});

ui.clave.addEventListener('input', () => { if (S.phrase && ui.clave.value !== S.phrase.text) S.phrase = null; renderKey(); renderAction(); $('#crear-frase').hidden = mode() === 'abrir' || !!S.phrase; });
ui.repite.addEventListener('input', () => { renderKey(); renderAction(); });
$('#ver-clave').onclick = () => { setKeyVisible(ui.clave.type === 'password'); renderKey(); renderAction(); };
for (const i of [ui.clave, ui.repite]) {
  const caps = (e) => { if (e.getModifierState) ui.mayusculas.hidden = !e.getModifierState('CapsLock'); };
  i.addEventListener('keydown', caps);
  i.addEventListener('keyup', caps);
  i.addEventListener('blur', () => { ui.mayusculas.hidden = true; });
}
$('#crear-frase').onclick = useNewPhrase;
$('#otra-frase').onclick = useNewPhrase;
$('#copiar-frase').onclick = () => copy(S.phrase.text, true);
$('#menos-palabras').onclick = () => { prefs.words = Math.max(5, prefs.words - 1); savePrefs(); useNewPhrase(); };
$('#mas-palabras').onclick = () => { prefs.words = Math.min(12, prefs.words + 1); savePrefs(); useNewPhrase(); };
ui.recuperacion.onchange = ui.maximo.onchange = () => {
  const ms = stretchTime(C.LEVELS.maximo.kdf);
  $('#nota-maximo').textContent = 'Dos cifrados distintos, uno dentro del otro, y más memoria para probar cada clave.' + (ui.maximo.checked ? ' En este equipo tardará unos ' + Math.max(2, Math.round(ms / 1000)) + ' segundos, y puede no abrirse en móviles con poca memoria.' : '');
  render();
};
$('#elegir-llave').onclick = () => { if (S.keyfile) { S.keyfile = null; render(); } else $('#entrada-llave').click(); };

function go() {
  if (missing() || S.task) return;
  if (mode() === 'abrir') openNow(); else encryptNow();
}
ui.accion.onclick = go;
onEnter([ui.clave, ui.repite], go);
ui.formulario.onsubmit = (e) => e.preventDefault();
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && current === 'inicio' && !$('dialog[open]')) { e.preventDefault(); go(); }
  if (e.key === 'Escape' && S.task && current === 'proceso') S.task.cancel();
});
$('#cancelar').onclick = () => { if (S.task) S.task.cancel(); };
addEventListener('beforeunload', (e) => { if (S.task || (S.copy && S.copy.watch && S.copy.watch.writing) || (S.mailbox && S.mailbox.fresh && !S.mailbox.saved) || unsaved()) e.preventDefault(); });

new IntersectionObserver(([e]) => $('.accion').toggleAttribute('data-flota', !e.isIntersecting && e.boundingClientRect.top > 0)).observe($('#fin'));

/* ---------- Ajustes ---------- */
$('#abrir-ajustes').onclick = () => {
  for (const r of $$('input[name=tema]')) r.checked = r.value === prefs.theme;
  $('#espera').value = String(prefs.lock);
  $('#portapapeles').checked = prefs.clip;
  $('#ajustes').showModal();
};
for (const r of $$('input[name=tema]')) r.onchange = () => setTheme(r.value, $('#lampara'));
$('#cerrar-ajustes').onclick = () => $('#ajustes').close();
$('#espera').onchange = (e) => { prefs.lock = +e.target.value; savePrefs(); };
$('#portapapeles').onchange = (e) => { prefs.clip = e.target.checked; savePrefs(); };
for (const b of $$('[data-ayuda]')) b.onclick = () => openHelp(b.dataset.ayuda);

/* ---------- Arranque ---------- */
async function selfTest() {
  const kat = JSON.parse($('#kat').textContent);
  await probeWorkers();
  const m = new Motor();
  const results = await m.call('selftest', { kat });
  m.close();
  const bad = results.filter((r) => !r.ok);
  $('#pruebas').replaceChildren(...results.map((r) => el('li', { text: r.name + (r.ok ? ': bien' : ': FALLA. ' + r.error) })));
  if (bad.length) {
    $('#autotest').textContent = 'La comprobación ha fallado.';
    $('#grave').hidden = false;
    $('#grave').textContent = 'Este navegador no calcula bien el cifrado (' + bad.map((b) => b.name).join(', ') + '). Para no arriesgar tus datos, Cipher no funcionará aquí. Prueba con otro navegador.';
    return;
  }
  const b = C.backend();
  $('#autotest').textContent = 'Comprobado en este navegador: ' + results.length + ' de ' + results.length + (b.nativo ? '.' : ', sin su criptografía nativa.');
  S.ready = true;
  renderAction();
}
function readAddress() { // enlaces con un mensaje (#m=) o un buzón (#para=) dentro
  const h = location.hash;
  const m = /^#(m|para)=([A-Za-z0-9_-]+)/.exec(h);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search); // que no quede en la barra ni en el historial
  const b = C.fromBase64(m[2]);
  if (m[1] === 'para') setRecipient(b);
  else if (b) addMessage(b);
}
addEventListener('hashchange', () => { if (current !== 'proceso') { if (current === 'resultado') startOver(); readAddress(); } });

if (window.top !== window.self) { $('#grave').hidden = false; $('#grave').textContent = 'Estás viendo Cipher dentro de otra página. Para escribir una clave, ábrelo en su propia pestaña.'; }
render();
document.fonts.load('800 80px Atkinson').finally(paintTheme);
let sized = innerWidth;
addEventListener('resize', () => { if (innerWidth !== sized) { sized = innerWidth; paintBand(); for (const s of Seal.all) if (s.cv.isConnected) s.draw(); } });
dictionaryReady.then(renderKey);
selfTest();
watchWasCut();
readAddress();
