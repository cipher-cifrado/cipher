# Componentes de terceros

`cipher.html`, `index.html` y los sobres llevan dentro estos componentes. Las licencias completas están en [vendor/licencias](vendor/licencias) y también en la propia aplicación, en «Licencia y créditos», al final de la Ayuda.

| Componente | Para qué | Licencia |
| --- | --- | --- |
| [hash-wasm](https://github.com/Daninet/hash-wasm) 4.13.0 | Argon2id en WebAssembly | [MIT](vendor/licencias/hash-wasm.txt), © 2020 Dani Biró |
| [noble-ciphers](https://github.com/paulmillr/noble-ciphers) 2.5.0 | ChaCha20-Poly1305, y AES-GCM si el navegador no lo ofrece | [MIT](vendor/licencias/noble-ciphers.txt), © 2022 Paul Miller, © 2016 Thomas Pornin |
| [noble-hashes](https://github.com/paulmillr/noble-hashes) 2.5.1 | Funciones resumen, y Argon2id sin WebAssembly | [MIT](vendor/licencias/noble-hashes.txt), © 2022 Paul Miller |
| [noble-curves](https://github.com/paulmillr/noble-curves) 2.5.2 | X25519 | [MIT](vendor/licencias/noble-curves.txt), © 2022 Paul Miller |
| [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum) 0.8.2 | ML-KEM-768 y X-Wing | [MIT](vendor/licencias/noble-post-quantum.txt), © 2024 Paul Miller |
| [qr](https://github.com/paulmillr/qr) 0.7.3 | Códigos QR | [MIT](vendor/licencias/qr.txt), © 2023 Paul Miller |
| [scure-bip39](https://github.com/paulmillr/scure-bip39) 2.5.0 | Lista de palabras en español para las frases | [MIT](vendor/licencias/scure-bip39.txt), © 2022 Patricio Palladino, Paul Miller |
| [zxcvbn-ts](https://github.com/zxcvbn-ts/zxcvbn) 4.1.3 | Diccionarios del medidor de claves | [MIT](vendor/licencias/zxcvbn-ts.txt), y [las fuentes de los datos](vendor/licencias/diccionarios.txt) |
| [Atkinson Hyperlegible Next](https://github.com/googlefonts/atkinson-hyperlegible-next) y [Mono](https://github.com/googlefonts/atkinson-hyperlegible-next-mono) | La letra | [OFL 1.1](vendor/licencias/atkinson-hyperlegible-next.txt), Braille Institute of America |

Cambios respecto a los originales: las bibliotecas van empaquetadas y minimizadas (`tools/vendor`); de la lista de palabras se han quitado las que llevan «ñ» y algunas desagradables, y no lleva tildes; los diccionarios están recortados; la letra se ha reducido a los caracteres que se usan (`tools/gen_fuentes.py`).

`cipher.py` usa [cryptography](https://github.com/pyca/cryptography) (Apache 2.0 o BSD), que se instala aparte. El ejecutable para Windows la lleva dentro, junto con Python (licencia PSF), y está hecho con [PyInstaller](https://pyinstaller.org). Todas esas licencias van en él: `cipher-windows.exe licenses`.
