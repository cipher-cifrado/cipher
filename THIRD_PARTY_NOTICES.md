# Componentes de terceros

`cipher.html` incluye, embebidos, los siguientes componentes. Sus licencias completas están en `vendor/`.

| Componente | Uso | Licencia | Fichero |
| --- | --- | --- | --- |
| [hash-wasm](https://github.com/Daninet/hash-wasm) 4.12.0 — módulo Argon2 | Derivación de clave Argon2id (WebAssembly) | MIT © 2020 Dani Biró | [vendor/hash-wasm.LICENSE](vendor/hash-wasm.LICENSE) |
| [Instrument Serif](https://github.com/Instrument/instrument-serif) (vía Fontsource 5.3.0) | Tipografía del título | SIL Open Font License 1.1 | [vendor/fonts/InstrumentSerif-OFL.txt](vendor/fonts/InstrumentSerif-OFL.txt) |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (vía Fontsource 5.3.0) | Tipografía de la interfaz | SIL Open Font License 1.1 | [vendor/fonts/JetBrainsMono-OFL.txt](vendor/fonts/JetBrainsMono-OFL.txt) |
| [EFF Large Wordlist](https://www.eff.org/dice) | Generador de frases (7 776 palabras) | [CC BY 3.0 US](https://creativecommons.org/licenses/by/3.0/us/) © Electronic Frontier Foundation | [vendor/eff_large_wordlist.txt](vendor/eff_large_wordlist.txt) |

La lista de la EFF se usa sin cambios en las palabras; solo se ha quitado la columna de números de dados.

`cipher.py` usa, sin incluirlas, las bibliotecas [cryptography](https://github.com/pyca/cryptography)
(Apache 2.0 / BSD) y [argon2-cffi](https://github.com/hynek/argon2-cffi) (MIT), que se instalan con `pip`.
