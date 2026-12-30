// Criptografía de respaldo y piezas que los navegadores aún no ofrecen de forma nativa.
import { argon2id as argon2idWasm } from 'hash-wasm';
import { argon2id as argon2idJs } from '@noble/hashes/argon2.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';

globalThis.CipherVendor = Object.assign(globalThis.CipherVendor || {}, {
  argon2idWasm: (password, salt, m, t, p, n) =>
    argon2idWasm({ password, salt, memorySize: m, iterations: t, parallelism: p, hashLength: n, outputType: 'binary' }),
  argon2idJs: (password, salt, m, t, p, n) => argon2idJs(password, salt, { m, t, p, dkLen: n, maxmem: 2 ** 32 - 1 }),
  chacha20poly1305,
  gcm,
  hkdf: (ikm, salt, info, n) => hkdf(sha256, ikm, salt, info, n),
  hmac: (key, data) => hmac(sha256, key, data),
  sha256,
  pbkdf2: (pw, salt, c, n) => pbkdf2(sha256, pw, salt, { c, dkLen: n }),
});
