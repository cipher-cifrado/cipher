/* ---------- Solo en la versión publicada en la web ----------
 * Instalarla, que funcione sin conexión, abrir un .enc con doble clic y recibir cosas desde «Compartir». */
document.body.dataset.web = '';
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(trusted.createScriptURL('sw.js')).catch(() => {}); // sin él, la página funciona igual
  const shared = /^\?compartido(=\w+)?$/.test(location.search) && location.search.slice(12);
  if (shared !== false) { // viene del menú «Compartir» del móvil: el contenido está en la memoria del trabajador
    history.replaceState(null, '', location.pathname);
    navigator.serviceWorker.ready.then((r) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => {
        if (e.data.lost) { toast('Lo que has compartido no ha llegado. Vuelve a compartirlo.'); return; }
        if (e.data.text) { ui.texto.value = e.data.text; ui.texto.dispatchEvent(new Event('input')); }
        if (e.data.files.length) receive(e.data.files.map((file) => ({ file })));
      };
      r.active.postMessage({ compartido: shared }, [ch.port2]);
    });
  }
}
if (window.launchQueue) {
  launchQueue.setConsumer(async (p) => {
    if (p.files && p.files.length) receive(await Promise.all(p.files.map(async (h) => ({ file: await h.getFile() }))));
  });
}
/* Instalarla. Chrome y Edge avisan de que se puede y abren su ventana. En el iPhone no hay aviso: se cuentan los pasos. */
let installPrompt = null;
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
function offerInstall(yes) {
  $('#instalar').hidden = $('#instalar-pie').hidden = !yes;
  $('#instala').hidden = !yes || prefs.install === false || !matchMedia('(pointer: coarse)').matches;
}
async function install() {
  if (installPrompt) { const p = installPrompt; installPrompt = null; offerInstall(false); await p.prompt(); return; }
  ask('Instalar en el iPhone o el iPad', [el('ol', { class: 'pasos' }, el('li', { text: 'Abre esta página en Safari.' }), el('li', { text: 'Pulsa el botón de compartir: un cuadrado con una flecha hacia arriba.' }), el('li', { text: 'Elige «Añadir a pantalla de inicio».' }))], [{ label: 'Entendido', value: null, main: true }]);
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; offerInstall(true); });
addEventListener('appinstalled', () => offerInstall(false));
for (const id of ['instalar', 'instalar-pie', 'instalar-ya']) $('#' + id).onclick = install;
$('#instalar-no').onclick = () => { prefs.install = false; savePrefs(); $('#instala').hidden = true; };
if (isApple && !installed) offerInstall(true);
