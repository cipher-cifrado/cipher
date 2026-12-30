/* ---------- Luz natural y luz ultravioleta ---------- */
const darkMedia = matchMedia('(prefers-color-scheme: dark)');
const isUV = () => (prefs.theme ? prefs.theme === 'uv' : darkMedia.matches);

function paintTheme() {
  if (prefs.theme) root.dataset.tema = prefs.theme; else delete root.dataset.tema;
  $('#lampara use').setAttribute('href', isUV() ? '#i-sol' : '#i-uv');
  $('meta[name=theme-color]').content = ink('papel');
  paintBand();
  for (const s of Seal.all) s.repaint();
}
function setTheme(theme, from) {
  prefs.theme = theme;
  savePrefs();
  if (!document.startViewTransition || reduced.matches || !from) { paintTheme(); return; }
  // La lámpara se enciende: la luz nueva se abre en círculo desde el botón.
  const b = from.getBoundingClientRect();
  const x = b.left + b.width / 2;
  const y = b.top + b.height / 2;
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const t = document.startViewTransition(paintTheme);
  t.ready.then(() => root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] }, { duration: 420, easing: 'cubic-bezier(.3,0,.2,1)', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
}

/* ---------- La banda de la cabecera ----------
 * Un grabado a línea: el nombre no está encima, sino en el grosor de las propias líneas. */
function paintBand() {
  const cv = $('#banda');
  const W = cv.clientWidth;
  const H = cv.clientHeight;
  if (!W || !H) return;
  const q = Math.min(devicePixelRatio || 1, 2.5);
  cv.width = W * q;
  cv.height = H * q;
  const x = cv.getContext('2d');
  x.scale(q, q);
  const size = H * 0.79;
  const pad = Math.max(Math.min(40, Math.max(16, W * 0.04)), (W - 1120) / 2 + 40) - size * 0.03;
  const m = document.createElement('canvas');
  const mw = m.width = Math.min(W, Math.ceil(pad + size * 4));
  m.height = H;
  const y = m.getContext('2d', { willReadFrequently: true });
  y.font = `800 ${size}px Atkinson, system-ui, sans-serif`;
  y.filter = 'blur(.8px)';
  y.fillText('Cipher', pad, H * 0.735);
  const px = y.getImageData(0, 0, mw, H).data;
  const dark = (a, b) => { a |= 0; b |= 0; return a < 0 || b < 0 || a >= mw || b >= H ? 0 : px[(b * mw + a) * 4 + 3] / 255; };
  const g = x.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, ink('verde'));
  g.addColorStop(0.5, ink('indigo'));
  g.addColorStop(1, ink('rosa'));
  x.fillStyle = g;
  const gap = H / 29;
  const holes = $$('.mandos button').map((b) => { const r = b.getBoundingClientRect(); return r.left + r.width / 2; }); // sitio para los botones
  for (let i = -3; i < H / gap + 3; i++) {
    const up = [];
    const down = [];
    for (let a = 0; a <= W + 2; a += 1.5) {
      const v = i * gap + Math.sin(a / 61 + i * 0.085) * H * 0.047 + Math.sin(a / 23 + i * 0.19) * H * 0.011;
      let t = gap * (0.085 + dark(a, v) * 0.36);
      for (const h of holes) t *= Math.min(1, Math.max(0, (Math.hypot(a - h, (v - H / 2) * 1.15) - 28) / 16));
      up.push(a, v - t);
      down.push(a, v + t);
    }
    x.beginPath();
    x.moveTo(up[0], up[1]);
    for (let k = 2; k < up.length; k += 2) x.lineTo(up[k], up[k + 1]);
    for (let k = down.length - 2; k >= 0; k -= 2) x.lineTo(down[k], down[k + 1]);
    x.fill();
  }
}
