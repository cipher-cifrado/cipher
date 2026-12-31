/* ---------- Dónde se guarda lo que va saliendo ---------- */
class MemorySink {
  constructor() { this.parts = []; this.size = 0; this.loose = 0; }
  async write(c) {
    this.parts.push(c);
    this.size += c.length;
    this.loose += c.length;
    if (this.loose > 5e7) { this.parts = [new Blob(this.parts)]; this.loose = 0; } // en un Blob el navegador puede llevarlo a disco
  }
  async finish(type) { const b = new Blob(this.parts, { type: type || 'application/octet-stream' }); this.parts = []; return b; }
  async abort() { this.parts = []; }
}
class FileSink { // directo a disco: no ocupa memoria por grande que sea
  constructor(handle) { this.handle = handle; this.size = 0; }
  async write(c) { if (!this.w) this.w = await this.handle.createWritable(); await this.w.write(c); this.size += c.size === undefined ? c.length : c.size; }
  async finish() { if (!this.w) this.w = await this.handle.createWritable(); await this.w.close(); return this.handle.getFile(); }
  async abort() { try { if (this.w) await this.w.abort(); } catch (e) { /* ya estaba cerrado */ } }
}
const BIG = 4e8; // a partir de aquí se pide el destino antes de empezar, si el navegador deja escribir en disco

/* ---------- Guardar en el equipo ---------- */
const urls = new Set();
function blobURL(blob) { const u = URL.createObjectURL(blob); urls.add(u); return u; }
function saveBlob(blob, name) {
  const url = blobURL(blob);
  const a = el('a', { href: url, download: safePart(name), class: 'fuera' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => { URL.revokeObjectURL(url); urls.delete(url); }, 60000); // la descarga ya ha empezado: que lo guardado no se quede en la memoria
}

/* ZIP sin comprimir: basta para llevarse varios ficheros de una vez, y cualquier sistema lo abre. */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; t[n] = c; } return t; })();
class Zip {
  constructor() { this.parts = []; this.index = []; this.at = 0; }
  _add(b) { this.parts.push(b); this.at += b.size === undefined ? b.length : b.size; }
  begin(name, mtime) { this.now = { name: te.encode(name), mtime: mtime || Date.now(), crc: -1, size: 0, data: new MemorySink() }; }
  async write(c) {
    let x = this.now.crc;
    for (let i = 0; i < c.length; i++) x = CRC[(x ^ c[i]) & 255] ^ (x >>> 8);
    this.now.crc = x;
    this.now.size += c.length;
    await this.now.data.write(c);
  }
  async end() {
    const f = this.now;
    const d = new Date(f.mtime);
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const common = new Uint8Array(26); // de «versión necesaria» a «longitud extra»
    const v = new DataView(common.buffer);
    [[0, 20], [2, 0x0800], [4, 0], [6, time], [8, date]].forEach(([o, n]) => v.setUint16(o, n, true));
    v.setUint32(10, (f.crc ^ -1) >>> 0, true);
    v.setUint32(14, f.size, true);
    v.setUint32(18, f.size, true);
    v.setUint16(22, f.name.length, true);
    this.index.push({ common, name: f.name, at: this.at });
    this._add(C.concat(Uint8Array.of(0x50, 0x4b, 3, 4), common, f.name));
    this._add(await f.data.finish());
    if (this.at > 4e9) throw new C.CipherError('TOO_BIG');
  }
  finish() {
    const start = this.at;
    for (const f of this.index) {
      const tail = new Uint8Array(14);
      const v = new DataView(tail.buffer);
      v.setUint32(6, 0o100644 * 65536, true);
      v.setUint32(10, f.at, true);
      this._add(C.concat(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 3), f.common, tail, f.name));
    }
    const end = new Uint8Array(22);
    const v = new DataView(end.buffer);
    v.setUint32(0, 0x06054b50, true);
    v.setUint16(8, this.index.length, true);
    v.setUint16(10, this.index.length, true);
    v.setUint32(12, this.at - start, true);
    v.setUint32(16, start, true);
    this._add(end);
    return new Blob(this.parts, { type: 'application/zip' });
  }
}

/* ---------- Sacar lo que hay en un paquete abierto ---------- */
async function entryBlob(motor, sid, index, type, onProgress) {
  const sink = new MemorySink();
  await motor.call('read', { sid, index }, { chunk: (c) => sink.write(c), progress: onProgress });
  return sink.finish(type);
}
const FATAL = ['QuotaExceededError', 'NotAllowedError', 'SecurityError']; // si pasa con un fichero, pasará con todos
async function freeName(dir, name) { // uno que no esté ya en la carpeta: no se pisa nada
  for (let k = 1; ; k++) {
    const dot = name.lastIndexOf('.');
    const n = k === 1 ? name : dot > 0 ? name.slice(0, dot) + ' (' + k + ')' + name.slice(dot) : name + ' (' + k + ')';
    try { await dir.getFileHandle(n); } catch (e) { if (e.name === 'NotFoundError') return n; if (e.name !== 'TypeMismatchError') throw e; }
  }
}
/* files: [{ sid, index, name, size, mtime }]. Con carpeta elegida escribe directamente; si no, un ZIP.
 * En una carpeta, si uno no se puede guardar se sigue con los demás. Devuelve los que han fallado: [{ path, error }]. */
async function saveMany(motor, files, folder, zipName, onProgress) {
  const total = files.reduce((a, f) => a + f.size, 0);
  let done = 0;
  const tick = (f) => (d) => onProgress && onProgress(done + d, total, f);
  const names = uniqueNames(files.map((f) => safePath(f.name)));
  const failed = [];
  const zip = folder ? null : new Zip();
  for (const [i, f] of files.entries()) {
    const read = (to) => motor.call('read', { sid: f.sid, index: f.index }, { chunk: (c) => to.write(c), progress: tick(f) });
    if (zip) { zip.begin(names[i], f.mtime); await read(zip); await zip.end(); done += f.size; continue; }
    let sink = null;
    let dir = folder;
    let name = '';
    try {
      const parts = names[i].split('/');
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      name = await freeName(dir, parts[parts.length - 1]);
      sink = new FileSink(await dir.getFileHandle(name, { create: true }));
      await read(sink);
      await sink.finish();
    } catch (e) {
      if (sink) { await sink.abort(); await dir.removeEntry(name).catch(() => {}); }
      if (e.code === 'ABORTED' || FATAL.includes(e.name)) throw e;
      failed.push({ path: f.name, error: e });
    }
    done += f.size;
  }
  if (zip) saveBlob(zip.finish(), zipName + '.zip');
  return failed;
}

/* ---------- Qué se puede ver sin guardarlo ---------- */
const KINDS = {
  imagen: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' },
  audio: { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' },
  video: { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/mp4', ogv: 'video/ogg' },
  pdf: { pdf: 'application/pdf' },
};
const TEXTS = new Set('txt md markdown csv tsv log json xml yml yaml ini conf cfg env properties sql py js mjs cjs ts tsx jsx java kt c h cpp cs go rs rb php css scss html htm sh bat ps1 r tex srt vtt ics vcf eml asc pem pub crt gpx geojson toml gitignore'.split(' '));
function previewKind(name, size) {
  const ext = extension(name);
  for (const k in KINDS) if (KINDS[k][ext]) return size > (k === 'video' || k === 'audio' ? 1.5e9 : 2e8) || (k === 'pdf' && !navigator.pdfViewerEnabled) ? null : { kind: k, type: KINDS[k][ext] };
  return TEXTS.has(ext) || !ext && size < 2e5 ? { kind: 'texto', type: 'text/plain' } : null;
}
