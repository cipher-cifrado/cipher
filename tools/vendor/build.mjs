/* Empaqueta en vendor/ las bibliotecas y listas que cipher.html lleva dentro.
 *
 *   cd tools/vendor && npm ci && npm run build
 *
 * Solo hace falta para actualizar versiones: el resultado está guardado en el repositorio
 * y build.py no necesita Node. La salida es determinista (mismas versiones, mismos bytes). */
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as common from '@zxcvbn-ts/language-common';
import * as es from '@zxcvbn-ts/language-es-es';
import { wordlist as bipEs } from '@scure/bip39/wordlists/spanish.js';
import { wordlist as bipEn } from '@scure/bip39/wordlists/english.js';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'vendor');
const nm = (...p) => join(here, 'node_modules', ...p);
const pkg = (n) => JSON.parse(readFileSync(nm(n, 'package.json'), 'utf8'));
mkdirSync(join(out, 'licencias'), { recursive: true });

for (const name of ['core', 'pq', 'qr']) {
  await build({
    entryPoints: [join(here, name + '.js')], outfile: join(out, name + '.min.js'),
    bundle: true, minify: true, format: 'iife', target: 'es2020', legalComments: 'none', charset: 'ascii',
  });
}

// ---- Palabras para las frases: lista BIP-39 en español, sin tildes para teclearla en cualquier teclado.
// Fuera las que llevan ñ y las que nadie quiere apuntar en un papel.
const plain = (w) => w.normalize('NFD').replace(/n\u0303/g, 'ñ').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
const avoid = new Set(('aborto abuso acoso bomba cadaver cancer cárcel carcel culpa crimen diablo droga esclavo golpe horror infierno ladron ' +
  'matar muerte muslo negro odio pecado pistola preso sangre sexo sida suicidio terror tumba tumor veneno verdugo victima virus fraude gordo feo feto').split(' '));
const words = [...new Set(bipEs.map(plain))].filter((w) => !w.includes('ñ') && !avoid.has(w)).sort();
writeFileSync(join(out, 'palabras-es.txt'), words.join('\n') + '\n');

// ---- Diccionario del medidor de claves. Una lista por línea; en cada línea, por orden de frecuencia.
const top = (list, n) => { const s = new Set(); for (const w of list) { const p = plain(String(w)); if (p.length >= 3 && p.length <= 24 && !/\s/.test(p)) s.add(p); if (s.size >= n) break; } return [...s]; };
const d = { ...common.dictionary, ...es.dictionary };
const lists = [
  top(d['passwords-common'], 6000),
  top(d['commonWords-es-es'], 9000),
  top([...d['firstnames-es-es'], ...d['lastnames-es-es'].slice(0, 900)], 2000),
  top(bipEn, 2048),
];
// Para que ocupe menos, cada lista se parte en tramos de frecuencia y cada tramo va en orden alfabético
// quitando el prefijo común con la palabra anterior: «4a» tras «casar» es «casaa». El medidor solo
// necesita saber en qué tramo cae una palabra, no su puesto exacto.
const TRAMOS = [30, 100, 300, 1000, 3000, 1e9];
const encode = (list) => TRAMOS.map((end, i) => {
  let prev = '';
  return list.slice(i ? TRAMOS[i - 1] : 0, end).sort((a, b) => (a < b ? -1 : 1)).map((w) => {
    let n = 0; while (n < 9 && n < prev.length && n < w.length && prev[n] === w[n]) n++;
    prev = w; return '~' + n + w.slice(n);
  }).join('');
}).join('|');
writeFileSync(join(out, 'diccionario.deflate'), deflateRawSync(lists.map(encode).join('\n'), { level: 9 }));

// ---- Licencias de todo lo anterior
const fs = await import('node:fs');
const versions = {};
const copy = (file, name, wanted) => {
  cpSync(nm(name, wanted), join(out, 'licencias', file + '.txt'));
  versions[file] = pkg(name).version + ' (' + (file === 'qr' ? 'MIT' : pkg(name).license) + ')';
};
copy('hash-wasm', 'hash-wasm', 'LICENSE');
copy('noble-ciphers', '@noble/ciphers', 'LICENSE');
copy('noble-hashes', '@noble/hashes', 'LICENSE');
copy('noble-curves', '@noble/curves', 'LICENSE');
copy('noble-post-quantum', '@noble/post-quantum', 'LICENSE');
copy('scure-bip39', '@scure/bip39', 'LICENSE');
copy('qr', 'qr', 'LICENSE-MIT');
writeFileSync(join(out, 'licencias', 'diccionarios.txt'), [
  'vendor/diccionario.deflate se genera con tools/vendor/build.mjs a partir de los datos de zxcvbn-ts',
  '(' + pkg('@zxcvbn-ts/language-common').version + ' y ' + pkg('@zxcvbn-ts/language-es-es').version + ', https://github.com/zxcvbn-ts/zxcvbn, licencia MIT), recortados y sin tildes.', '',
  'Contraseñas frecuentes: Mark Burnett, "ten million passwords", dominio público.',
  'Nombres y apellidos: estadísticas del Instituto Nacional de Estadística (INE).',
  'Palabras en inglés: lista BIP-39 (MIT).', '',
  '---- @zxcvbn-ts/language-es-es, NOTICE.md ----', '', readFileSync(nm('@zxcvbn-ts/language-es-es', 'NOTICE.md'), 'utf8').trim(), '',
  '---- @zxcvbn-ts/language-common, THIRD_PARTY_LICENSES.md (passwords.json) ----', '',
  readFileSync(nm('@zxcvbn-ts/language-common', 'THIRD_PARTY_LICENSES.md'), 'utf8').split('diceware.json:')[0].trim(), '',
].join('\n'));
versions['zxcvbn-ts (diccionarios)'] = pkg('@zxcvbn-ts/language-es-es').version + ' (MIT, ODC-BY)';
writeFileSync(join(out, 'versiones.json'), JSON.stringify(versions, null, 1) + '\n');

for (const f of ['core.min.js', 'pq.min.js', 'qr.min.js', 'palabras-es.txt', 'diccionario.deflate']) console.log(f.padEnd(22), fs.statSync(join(out, f)).size, 'B');
console.log('palabras', words.length, '=', Math.log2(words.length).toFixed(3), 'bits por palabra;', 'diccionario', lists.map((l) => l.length).join(' + '));
