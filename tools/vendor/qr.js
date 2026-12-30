import encodeQR from 'qr';

globalThis.CipherVendor = Object.assign(globalThis.CipherVendor || {}, { qr: (text, opts) => encodeQR(text, 'raw', opts) });
