/* Guilloches: las líneas finas entrelazadas de billetes y pasaportes.
 *
 * Cada cosa cifrada tiene un identificador al azar en su cabecera. De él sale su sello: una roseta que
 * siempre se dibuja igual para el mismo fichero y distinta para cualquier otro. Sirve para que dos personas
 * comprueben de un vistazo que hablan del mismo cifrado. No revela nada: el identificador es público. */
(function (root) {
  'use strict';

  const TAU = Math.PI * 2;

  /* Números repetibles a partir de unos bytes (sfc32). Solo para dibujar, nunca para cifrar. */
  function dice(bytes) {
    const s = [0x9e3779b9, 0x243f6a88, 0xb7e15162, 1];
    for (let i = 0; i < bytes.length; i++) s[i % 3] = Math.imul(s[i % 3] ^ bytes[i], 0x01000193) >>> 0;
    const next = () => {
      const t = (s[0] + s[1] + s[3]) | 0;
      s[3] = (s[3] + 1) | 0;
      s[0] = s[1] ^ (s[1] >>> 9);
      s[1] = (s[2] + (s[2] << 3)) | 0;
      s[2] = ((s[2] << 21) | (s[2] >>> 11)) + t | 0;
      return (t >>> 0) / 4294967296;
    };
    for (let i = 0; i < 12; i++) next();
    return { next, int: (a, b) => a + Math.floor(next() * (b - a + 1)), pick: (list) => list[Math.floor(next() * list.length)] };
  }

  /* Tres familias de curvas, cada una con su trama. Devuelven el radio (0 a 1) para un ángulo y una línea. */
  const FAMILIES = {
    // banda tejida: la misma onda, desfasada de una línea a otra
    band: (d) => { const p = d.lobes; const m = d.mod; return (t, k) => d.c + d.a * Math.sin(p * t + k * TAU) * (1 - m + m * Math.cos(d.beat * t)); },
    // pétalos anidados: la misma forma, cada vez más abierta
    petals: (d) => { const p = d.lobes; return (t, k) => d.c - d.a + 2 * d.a * k * (0.62 + 0.38 * Math.cos(p * t + d.twist * k)); },
    // óvalos girados: la trama clásica del torno de guillochar
    ovals: (d) => { const lo = d.c - d.a; const hi = d.c + d.a; const p = d.oval; return (t, k) => { const x = (p / 2) * (t + (k * TAU) / p); return (lo * hi) / Math.sqrt((lo * Math.cos(x)) ** 2 + (hi * Math.sin(x)) ** 2); }; },
  };

  /* Describe la roseta de un identificador: de fuera a dentro, qué familia, cuántas líneas y con qué forma. */
  function plan(id) {
    const r = dice(id);
    const layers = [];
    const outer = r.pick(['band', 'ovals', 'band']);
    layers.push({ kind: outer, c: 0.79, a: 0.13 + r.next() * 0.035, n: 34, lobes: r.int(14, 34), beat: r.int(4, 9), mod: 0.18 + r.next() * 0.3, oval: r.pick([2, 4, 6]), twist: 0 });
    layers.push({ kind: r.pick(['petals', 'band', 'ovals']), c: 0.455, a: 0.165 + r.next() * 0.04, n: 28, lobes: r.int(6, 13), beat: r.int(3, 6), mod: r.next() * 0.35, oval: r.pick([2, 3, 4, 5]), twist: r.next() * 1.8 });
    layers.push({ kind: r.pick(['band', 'petals']), c: 0.165, a: 0.085 + r.next() * 0.03, n: 16, lobes: r.int(5, 9), beat: r.int(2, 4), mod: r.next() * 0.3, oval: 3, twist: r.next() * 1.4 });
    layers.push({ kind: 'band', c: 0.972, a: 0.016, n: 4, lobes: r.int(5, 9) * 16, beat: 1, mod: 0, oval: 2, twist: 0 });
    return layers.map((l) => Object.assign(l, { phase: r.next() * TAU }));
  }

  function layerPath(layer, size, line) {
    const f = FAMILIES[layer.kind](layer);
    const k = layer.n === 1 ? 0 : line / layer.n;
    const steps = Math.max(240, Math.min(1400, Math.round((layer.kind === 'band' ? layer.lobes * 26 : 420) * Math.max(0.6, size / 420))));
    const path = new Path2D();
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * TAU;
      const rad = f(t, layer.kind === 'petals' ? (line + 1) / layer.n : k) * size / 2;
      const x = size / 2 + rad * Math.cos(t + layer.phase);
      const y = size / 2 + rad * Math.sin(t + layer.phase);
      if (i) path.lineTo(x, y); else path.moveTo(x, y);
    }
    return path;
  }

  /* Dibuja en un lienzo cuadrado. inks: [desde, hasta], para el degradado de dos tintas (impresión en iris). */
  function draw(ctx, size, layers, inks, weight) {
    const g = ctx.createLinearGradient(size * 0.12, size * 0.05, size * 0.88, size * 0.95);
    g.addColorStop(0, inks[0]);
    g.addColorStop(0.5, inks[1]);
    g.addColorStop(1, inks[2] || inks[0]);
    ctx.strokeStyle = g;
    ctx.lineJoin = 'round';
    ctx.lineWidth = weight || Math.max(0.45, size / 620);
    for (const l of layers) for (let i = 0; i < l.n; i++) ctx.stroke(layerPath(l, size, i));
  }

  root.Guilloche = { dice, plan, draw, layerPath };
})(typeof self !== 'undefined' ? self : globalThis);
