// X-Wing: X25519 + ML-KEM-768 (resistente a ordenadores cuánticos), para los buzones.
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

globalThis.CipherVendor = Object.assign(globalThis.CipherVendor || {}, { xwing: ml_kem768_x25519 });
