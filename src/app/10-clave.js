/* ---------- Frases al azar ---------- */
const WORDS = $('#palabras').textContent.trim().split(/\s+/);
function randomBelow(n) { // sin sesgo: descarta los valores que harían más probables unas palabras que otras
  const limit = Math.floor(4294967296 / n) * n;
  const b = new Uint32Array(1);
  do crypto.getRandomValues(b); while (b[0] >= limit);
  return b[0] % n;
}
function newPhrase(count) {
  const w = Array.from({ length: count }, () => WORDS[randomBelow(WORDS.length)]);
  return { text: w.join('-'), bits: count * Math.log2(WORDS.length) };
}

const strip = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/* Si parece una frase de Cipher copiada de un papel («Leon guardia Papilla…»), cómo se escribió al cifrar. */
const wordSet = new Set(WORDS);
function asWords(key) {
  const w = strip(key).trim().split(/[\s,.;_-]+/);
  return w.length >= 4 && w.every((x) => wordSet.has(x)) ? w.join('-') : '';
}
const asPhrase = (key) => { const p = asWords(key); return p === key ? '' : p; };

/* ---------- ¿Cuánto aguantaría una clave? ----------
 * Busca la forma más barata de construirla con lo que probaría un atacante (contraseñas filtradas, palabras,
 * nombres, fechas, teclas seguidas…) y suma los bits. Tira a la baja: mejor avisar de más que de menos. */
const BUCKETS = [30, 100, 300, 1000, 3000, 9000];
const dictionary = new Map();
const bigrams = new Float32Array(27 * 27);
const letter = (c) => (c >= 97 && c <= 122 ? c - 96 : 0);
const dictionaryReady = (async () => {
  try {
    const raw = C.fromBase64($('#diccionario').textContent);
    const text = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    text.split('\n').forEach((list, l) => list.split('|').forEach((bucket, b) => {
      const bits = Math.log2(BUCKETS[b]) + (l === 1 || l === 3 ? 0.5 : 0);
      let prev = '';
      for (const item of bucket.split('~').slice(1)) {
        prev = prev.slice(0, +item[0]) + item.slice(1);
        const w = strip(prev);
        if (!(dictionary.get(w) <= bits)) dictionary.set(w, bits);
        if (l) for (let i = 0; i <= w.length; i++) bigrams[letter(w.charCodeAt(i - 1) || 0) * 27 + letter(w.charCodeAt(i) || 0)]++;
      }
    }));
    for (const w of WORDS) dictionary.set(w, Math.min(dictionary.get(w) || 99, Math.log2(WORDS.length)));
    for (let a = 0; a < 27; a++) { // de recuentos a bits por letra
      let sum = 0;
      for (let b = 0; b < 27; b++) sum += bigrams[a * 27 + b] + 0.5;
      for (let b = 0; b < 27; b++) bigrams[a * 27 + b] = -Math.log2((bigrams[a * 27 + b] + 0.5) / sum);
    }
  } catch (e) { /* navegador sin descompresión: el medidor sigue, con menos vista */ }
})();
const ROWS = ['qwertyuiop', 'asdfghjklñ', 'zxcvbnm', '1234567890', 'abcdefghijklmnopqrstuvwxyz', '1qaz2wsx3edc4rfv5tgb', 'qazwsxedcrfvtgb'];
const WALKS = ROWS.flatMap((r) => [r, [...r].reverse().join('')]);
const SHORT = new Set('de la el en un se me te lo le al su si no ya yo tu mi es ha he os va ir do to of in is it my we on at be so'.split(' '));
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

function keyBits(key) {
  const chars = [...key.normalize('NFC')].slice(0, 200);
  const n = chars.length;
  if (!n) return 0;
  const again = /^(.+?)\1+$/su.exec(key);
  if (again && again[1].length < key.length) return keyBits(again[1]) + Math.log2(key.length / again[1].length);
  const flat = chars.map((c) => strip(c)[0] || c);
  const plain = flat.join('');
  const leet = flat.map((c) => LEET[c] || c).join('');
  const kind = chars.map((c) => (/\d/.test(c) ? 'd' : /\p{Lu}/u.test(c) ? 'U' : /\p{L}/u.test(c) ? 'l' : 's'));
  const counts = {};
  chars.forEach((c, i) => { if (kind[i] === 's') counts[c] = (counts[c] || 0) + 1; });
  const single = (i) => {
    const c = chars[i];
    if (kind[i] === 's') return counts[c] > 1 ? 3.5 / counts[c] + 0.3 : ' .-_,!?@#$*+&'.includes(c) ? 3.6 : 5;
    return kind[i] === 'd' ? 3.32 : 4.7;
  };
  const best = [0];
  const from = [0];
  const how = [''];
  for (let j = 1; j <= n; j++) {
    best[j] = Infinity;
    for (let i = Math.max(0, j - 26); i < j; i++) {
      const len = j - i;
      const w = plain.slice(i, j);
      let cost = Infinity;
      let kindOf = 'suelto';
      const use = (bits, name) => { if (bits < cost) { cost = bits; kindOf = name; } };
      if (len === 1) use(single(i) + (i && how[i] === 'suelto' && kind[i] !== kind[i - 1] ? 1.6 : 0), 'suelto');
      else {
        const upper = kind.slice(i, j).filter((k) => k === 'U').length;
        const caps = !upper ? 0 : upper === 1 && kind[i] === 'U' ? 0.6 : upper === len ? 1 : Math.min(len, upper * 1.6);
        const known = len === 2 && SHORT.has(w) ? 4.5 : dictionary.get(w);
        if (known !== undefined) use(known + caps, 'palabra');
        const l = leet.slice(i, j);
        if (l !== w && dictionary.has(l)) use(dictionary.get(l) + caps + 1.5, 'palabra');
        if (/^[a-z]{4,}$/.test(w)) { // no está en la lista, pero ¿suena a palabra?
          let m = 0;
          for (let k = 0; k <= len; k++) m += bigrams[letter(w.charCodeAt(k - 1) || 0) * 27 + letter(w.charCodeAt(k) || 0)];
          if (!dictionary.size) use(13 + 1.2 * (len - 4) + caps, 'palabra');
          else use((m / (len + 1) < 4 ? Math.min(m, 14 + 0.9 * (len - 4)) : m) + 1 + caps, 'palabra');
        }
        if (/^(19[2-9]\d|20[0-4]\d)$/.test(w)) use(6, 'año');
        if (/^\d{1,2}([/.-])\d{1,2}\1(\d{2}|\d{4})$/.test(w)) use(15, 'fecha');
        if (/^\d{6}$|^\d{8}$/.test(w) && +w.slice(0, 2) <= 31 && +w.slice(2, 4) <= 12 && +w.slice(0, 2) && +w.slice(2, 4)) use(14, 'fecha');
        if (len >= 3) {
          if (WALKS.some((r) => r.includes(w))) use(3.5 + Math.log2(len), 'seguidas');
          if (flat.slice(i, j).every((c) => c === flat[i])) use(single(i) + Math.log2(len), 'repetida');
        }
      }
      if (best[i] + cost < best[j]) { best[j] = best[i] + cost; from[j] = i; how[j] = kindOf; }
    }
  }
  // una palabra que ya había salido no aporta casi nada
  const seen = new Set();
  let bits = best[n];
  for (let j = n; j > 0; j = from[j]) if (how[j] === 'palabra') { const w = plain.slice(from[j], j); if (seen.has(w)) bits -= Math.max(0, best[j] - best[from[j]] - 1.5); seen.add(w); }
  return Math.max(0, bits);
}

/* Se mide contra alguien con miles de tarjetas gráficas (un millón de claves por segundo con este Argon2id). */
function verdict(bits) {
  const s = 2 ** (bits - 1) / 1e6;
  const time = s < 60 ? 'en segundos' : s < 7200 ? 'en minutos' : s < 172800 ? 'en unas horas' : s < 5e6 ? 'en unos días' : s < 6e7 ? 'en unos meses' : s < 6e9 ? 'en unos años' : '';
  if (bits < 34) return { level: 1, text: 'Muy débil. Se adivinaría ' + time + '.' };
  if (bits < 46) return { level: 2, text: 'Débil. Se adivinaría ' + time + '.' };
  if (bits < 57) return { level: 3, text: 'Buena. Aguantaría ' + (time ? time.replace('en unos ', '') : 'siglos') + '.' };
  return { level: 4, text: 'Muy buena. Nadie va a adivinarla.' };
}
