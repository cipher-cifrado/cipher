/* ---------- Sellos ---------- */
const NATURAL = { verde: '#0A5C53', indigo: '#2C3A8C', rosa: '#B8456E' };
function sealLayers(id, size, colors) { // una capa por plancha, como en la imprenta
  const mix = [[colors.verde, colors.indigo, colors.verde], [colors.rosa, colors.indigo, colors.rosa], [colors.verde, colors.verde, colors.verde], [colors.verde, colors.indigo, colors.verde]];
  return Guilloche.plan(id).map((layer, i) => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    Guilloche.draw(c.getContext('2d'), size, [layer], mix[i]);
    return c;
  });
}
class Seal {
  constructor(canvas) {
    this.cv = canvas;
    this.id = null;
    this.p = 0; // 0: marca de agua; 1: estampado; entre medias, a medio grabar
    Seal.all.add(this);
  }
  static of(id, p, cls) { // para listas y resultados
    const cv = el('canvas', { class: cls || 'sello', role: 'img', 'aria-label': 'Sello ' + sealNumber(id) });
    const s = new Seal(cv);
    s.set(id, p === undefined ? 1 : p);
    return cv;
  }
  set(id, p) {
    if (!id || !this.id || C.hex(id) !== C.hex(this.id)) { this.id = id; this.layers = null; }
    this.p = p;
    this.draw();
  }
  repaint() {
    if (!this.cv.isConnected && this.layers) { Seal.all.delete(this); return; }
    this.layers = null;
    this.draw();
  }
  draw() {
    if (!this.id) return;
    const side = this.cv.clientWidth || this.cv.width || 120;
    const size = Math.round(Math.min(900, side * Math.min(devicePixelRatio || 1, 2.5)));
    if (!this.layers || this.size !== size) {
      this.size = size;
      this.layers = sealLayers(this.id, size, { verde: ink('verde'), indigo: ink('indigo'), rosa: ink('rosa') });
    }
    if (this.cv.width !== size || this.cv.height !== size) this.cv.width = this.cv.height = size;
    const x = this.cv.getContext('2d');
    x.clearRect(0, 0, size, size);
    x.globalAlpha = 0.16;
    for (const l of this.layers) x.drawImage(l, 0, 0);
    x.globalAlpha = 1;
    if (this.p <= 0) return;
    this.layers.forEach((l, i) => { // cada anillo se graba en un sentido, como en un torno
      x.save();
      if (this.p < 1) {
        const from = -Math.PI / 2 + i * 0.7;
        const turn = Math.PI * 2 * this.p;
        x.beginPath();
        x.moveTo(size / 2, size / 2);
        if (i % 2) x.arc(size / 2, size / 2, size, from, from - turn, true); else x.arc(size / 2, size / 2, size, from, from + turn);
        x.closePath();
        x.clip();
      }
      x.drawImage(l, 0, 0);
      x.restore();
    });
  }
}
Seal.all = new Set();
