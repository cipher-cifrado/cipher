/* ---------- Solo en la versión publicada en la web ----------
 * Instalarla, que funcione sin conexión, abrir un .enc con doble clic y recibir cosas desde «Compartir». */
document.body.dataset.web = '';
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(trusted.createScriptURL('sw.js')).catch(() => {}); // sin él, la página funciona igual
  if (location.search === '?compartido') { // viene del menú «Compartir» del móvil: el contenido está en la memoria del trabajador
    history.replaceState(null, '', location.pathname);
    navigator.serviceWorker.ready.then((r) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => {
        if (e.data.text) { ui.texto.value = e.data.text; ui.texto.dispatchEvent(new Event('input')); }
        if (e.data.files.length) addFiles(e.data.files.map((file) => ({ file })));
      };
      r.active.postMessage('compartido', [ch.port2]);
    });
  }
}
if (window.launchQueue) {
  launchQueue.setConsumer(async (p) => {
    if (p.files && p.files.length) addFiles(await Promise.all(p.files.map(async (h) => ({ file: await h.getFile() }))));
  });
}
let installPrompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('#instalar').hidden = false; });
addEventListener('appinstalled', () => { $('#instalar').hidden = true; });
$('#instalar').onclick = async () => { await installPrompt.prompt(); $('#instalar').hidden = true; };
