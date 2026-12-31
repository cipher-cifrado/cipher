/* ---------- Ver sin guardar ----------
 * Lo que se mira se descifra en memoria, y se suelta al pasar a otro o al cerrar. Las fotos se pueden ampliar. */
let viewing = ''; // la dirección de lo que se está viendo
function letGo() { if (viewing) URL.revokeObjectURL(viewing); viewing = ''; }

async function preview(index, s = S.session, files = s.files) {
  const f = files[index];
  const d = $('#visor');
  const pv = previewKind(f.name, f.size);
  const seen = []; // los que se pueden ver
  files.forEach((x, i) => { if (hasEnc(s, x) && previewKind(x.name, x.size)) seen.push(i); });
  const at = seen.indexOf(index);
  const turn = seen.length > 1 ? (n) => preview(seen[(at + n + seen.length) % seen.length], s, files) : null;
  const remove = async () => { // y se sigue por el siguiente. Si era el último, por el anterior
    const others = [...seen.slice(at + 1), ...seen.slice(0, at).reverse()].map((i) => files[i].name);
    if (!(await removeFiles(s, [f.name])) || !d.open) return;
    for (const name of others) {
      const i = s.files.findIndex((x) => x.name === name);
      if (i >= 0) { preview(i, s); return; }
    }
    d.close();
  };

  const tool = (id, label, run, props) => el('button', Object.assign({ type: 'button', class: 'redondo', 'data-util': id, 'aria-label': label, title: label, onclick: run }, props), icon(id));
  const near = pv.kind === 'imagen' ? tool('ampliar', 'Ampliar', () => view && view.toggle()) : null;
  const area = el('div', { class: 'lienzo' + (near ? ' foto' : ''), tabindex: '-1' }); // al pulsar en ella, las teclas siguen valiendo
  const used = d.open && document.activeElement.dataset.util;
  d.replaceChildren(el('div', null,
    el('header', null, el('h2', { id: 't-visor', text: baseName(f.name).replace(HIDDEN, '') }), turn ? el('p', { class: 'ayuda', text: nf(at + 1, 0) + ' de ' + nf(seen.length, 0) }) : null),
    el('div', { class: 'utiles' }, near, turn ? tool('atras', 'Anterior', () => turn(-1)) : null, turn ? tool('sigue', 'Siguiente', () => turn(1)) : null, tool('guardar', 'Guardar', () => saveOne(f, s)),
      s === S.copy && !s.loose && !f.as ? tool('papelera', 'Eliminar', remove) : null),
    tool('quitar', 'Cerrar', () => d.close(), { autofocus: true }), area));
  let view = null; // la foto, cuando esté
  d.onkeydown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(VIDEO|AUDIO)$/.test(e.target.tagName)) return;
    const x = { ArrowRight: 1, ArrowLeft: -1 }[e.key] || 0;
    const y = { ArrowDown: 1, ArrowUp: -1 }[e.key] || 0;
    if (view && view.zoomed && (x || y)) { view.move(-90 * x, -90 * y); e.preventDefault(); } else if (x && turn) turn(x);
    else if (view && /^[+=\-0]$/.test(e.key)) view.step({ '-': 1 / 1.5, 0: 0 }[e.key] ?? 1.5);
  };
  if (!d.open) d.showModal(); else ($(`[data-util="${used}"]`, d) || $('[data-util=quitar]', d)).focus();
  letGo();
  d.onclose = () => { letGo(); d.replaceChildren(); };
  const late = setTimeout(() => { if (!area.children.length) area.append(el('p', { class: 'ayuda', text: 'Descifrando…' })); }, 300);
  try {
    const blob = await reading(s, f, (sid, i) => entryBlob(s.motor, sid, i, pv.type));
    if (!area.isConnected) return;
    if (pv.kind === 'texto') {
      const text = new TextDecoder().decode(await blob.slice(0, 2e6).arrayBuffer());
      const node = el('pre', { tabindex: '0', text: text + (blob.size > 2e6 ? '\n\n[Sigue. Guárdalo para verlo entero.]' : '') });
      area.replaceChildren(node);
      gestures(area, node, turn);
      return;
    }
    const url = viewing = URL.createObjectURL(blob);
    const node = near ? el('img', { src: url, alt: baseName(f.name), draggable: 'false' }) : pv.kind === 'pdf' ? el('iframe', { src: url, title: baseName(f.name) }) : el(pv.kind, { src: url, controls: true, playsinline: true });
    node.onerror = () => { view = null; if (near) near.hidden = true; area.replaceChildren(el('p', { text: 'Este navegador no sabe enseñar este tipo de fichero. Guárdalo y ábrelo con su programa.' })); };
    area.replaceChildren(node);
    if (pv.kind === 'pdf') return; // tiene sus propios mandos
    const lens = gestures(area, node, turn, near && ((on) => { // cambia el botón
      const label = on ? 'Ver entera' : 'Ampliar';
      if (near.title === label) return;
      near.title = label;
      near.setAttribute('aria-label', label);
      near.replaceChildren(icon(on ? 'reducir' : 'ampliar'));
    }));
    if (near) view = lens;
  } catch (e) { area.replaceChildren(el('p', { text: explain(e) })); } finally { clearTimeout(late); }
}

/* Los gestos del visor. Con el dedo, de lado, se pasa a otro (`turn`). Si es una foto (`changed`), además se amplía con dos
 * dedos, con la rueda o con dos toques, y ampliada se mueve arrastrando. k es cuánto está ampliada, y x e y, cuánto se ha
 * apartado del centro. */
function gestures(area, node, turn, changed) {
  let k = 1;
  let x = 0;
  let y = 0;
  const real = () => node.naturalWidth / (node.offsetWidth * devicePixelRatio) || 1; // a cuánto se ven todos sus píxeles
  const most = () => Math.max(5, real() * 3);
  const draw = (soft) => {
    node.classList.toggle('suave', !!soft);
    node.style.transform = k === 1 && !x && !y ? '' : 'translate(' + x + 'px, ' + y + 'px) scale(' + k + ')';
  };
  const place = (soft) => { // que no se salga: por los bordes no se ve más que la foto
    const keep = (v, size, space) => { const room = Math.max(0, (size * k - space) / 2); return Math.min(room, Math.max(-room, v)); };
    x = keep(x, node.offsetWidth, area.clientWidth);
    y = keep(y, node.offsetHeight, area.clientHeight);
    draw(soft);
    area.toggleAttribute('data-cerca', k > 1);
    if (changed) changed(k > 1);
  };
  const zoom = (to, px, py, soft) => { // alrededor de un punto, que se queda donde está
    to = Math.min(most(), to < 1.02 ? 1 : to);
    x = px - ((px - x) * to) / k;
    y = py - ((py - y) * to) / k;
    k = to;
    place(soft);
  };
  const point = (e) => { const r = area.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
  const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;

  const fingers = new Map();
  let from = null; // cómo estaba todo al apoyar o levantar el último dedo
  let tap = null; // el toque anterior
  const begin = (many) => { from = { k, x, y, many, t: performance.now(), on: [...fingers.values()] }; };
  area.onpointerdown = (e) => {
    if (e.button || (!changed && (e.pointerType === 'mouse' || e.target.closest('video, audio')))) return; // ahí mandan los suyos
    try { area.setPointerCapture(e.pointerId); } catch (x) { /* ya no está apoyado */ }
    fingers.set(e.pointerId, point(e));
    begin(fingers.size > 1);
  };
  area.onpointermove = (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, point(e));
    const [a, b] = fingers.values();
    const [a0, b0] = from.on;
    if (b && changed) {
      const m = middle(a, b);
      const m0 = middle(a0, b0);
      k = Math.min(most(), Math.max(1, (from.k * apart(a, b)) / apart(a0, b0)));
      x = m[0] - ((m0[0] - from.x) * k) / from.k;
      y = m[1] - ((m0[1] - from.y) * k) / from.k;
      place();
    } else if (k > 1) {
      x = from.x + a[0] - a0[0];
      y = from.y + a[1] - a0[1];
      place();
    } else if (turn && !from.many && e.pointerType !== 'mouse') {
      const [dx, dy] = [a[0] - a0[0], a[1] - a0[1]];
      if (!from.way && Math.hypot(dx, dy) > 8) from.way = Math.abs(dx) > Math.abs(dy) ? 'lado' : 'otro';
      if (from.way === 'lado') { x = dx; draw(); }
    }
  };
  const lift = (e) => {
    const last = fingers.get(e.pointerId);
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size) { begin(true); return; }
    const [dx, dy] = [last[0] - from.on[0][0], last[1] - from.on[0][1]];
    const now = performance.now();
    const time = now - from.t;
    if (from.way === 'lado') {
      const far = Math.abs(dx) > Math.min(120, area.clientWidth / 4) || (Math.abs(dx) > 30 && Math.abs(dx) / time > 0.5);
      if (far && e.type === 'pointerup') { turn(dx < 0 ? 1 : -1); return; }
      place(true);
    } else if (changed && !from.many && e.type === 'pointerup' && Math.hypot(dx, dy) < 10 && time < 350) {
      if (tap && now - tap.t < 350 && apart(tap.at, last) < 40) { zoom(k > 1 ? 1 : Math.min(8, Math.max(2, real())), last[0], last[1], true); tap = null; } else tap = { t: now, at: last };
    }
  };
  area.onpointerup = area.onpointercancel = lift;
  if (!changed) return null;
  area.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [px, py] = point(e);
    zoom(k * Math.exp((-e.deltaY * (e.deltaMode ? 20 : 1)) / (e.ctrlKey ? 100 : 400)), px, py);
  }, { passive: false });
  new ResizeObserver(() => place()).observe(area); // al girar el móvil o cambiar el tamaño de la ventana
  return {
    get zoomed() { return k > 1; },
    toggle() { zoom(k > 1 ? 1 : Math.min(8, Math.max(2, real())), 0, 0, true); },
    step(by) { zoom(by ? k * by : 1, 0, 0, true); },
    move(dx, dy) { x += dx; y += dy; place(true); },
  };
}
