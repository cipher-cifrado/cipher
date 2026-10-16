# Cipher — Documentación técnica

> Cifrado autenticado AES-256-GCM con derivación Argon2id, por bloques, 100 % local.
> Se distribuye como `cipher.html` (aplicación de un solo fichero, ~300 KB, sin red) y
> `cipher.py` (implementación de referencia en Python, compatible byte a byte).

**Versión del formato:** `BCPH v2` (lee también `v1`)

---

## 1. Qué cambia respecto al formato v1

| Área | v1 | v2 |
|---|---|---|
| Derivación de clave | PBKDF2-SHA256, 600 000 iter. | **Argon2id** 64 MiB · t=3 · p=4 (perfiles Máximo y Compatible) |
| Clave incorrecta | indistinguible de datos corruptos | **detectada al instante** por compromiso HMAC en la cabecera |
| Cabecera | sin autenticar (solo indirectamente) | **autenticada**: va como AAD en cada bloque y firmada por HMAC |
| Ficheros grandes | todo en memoria, un único bloque GCM | **bloques de 1 MiB** con nonce contador + marca de último bloque |
| Integridad parcial | — | detecta bloques alterados, **reordenados o truncados** |
| Metadatos | nombre empaquetado | nombre, tipo MIME, fecha y tamaño **cifrados** y autenticados |
| Segundo factor | — | **fichero llave** opcional mezclado vía HKDF |
| Contraseña | bytes tal cual | normalizada **Unicode NFC** (misma clave en Mac, Windows, móvil) |
| Ejecución | hilo principal (la UI se congela) | **Web Worker** con progreso, velocidad, ETA y cancelación |
| Red | Google Fonts en runtime | **cero red**: fuentes embebidas y CSP `connect-src 'none'` |
| Inyección de código | sin CSP | **CSP por hashes**: solo ejecuta los 3 scripts exactos del fichero |
| Verificación | — | **autotest** con 8 vectores conocidos en cada arranque |
| Recuperación sin navegador | — | **cipher.py** (CLI) descifra v1 y v2 |

---

## 2. Modelo de amenazas

**Protege frente a:** quien obtenga el `.enc` o el bloque de texto (nube, correo, USB perdido); manipulación de cualquier byte, bloque o cabecera; truncado y reordenación de bloques; ataques de diccionario masivos (Argon2id obliga a gastar 64 MiB de RAM por intento, lo que hunde el rendimiento de GPU y ASIC); que la página filtre datos por red (CSP lo impide incluso si hubiera un fallo en el código).

**No protege frente a:** contraseñas débiles (el medidor avisa y exige doble confirmación por debajo de ~45 bits); un equipo comprometido (keylogger, extensión maliciosa con acceso a la página); metadatos visibles fuera del cifrado (existencia, tamaño aproximado, fechas del sistema de ficheros); pérdida de la clave o del fichero llave — irrecuperable por diseño.

**Cuántica:** AES-256 conserva ~128 bits efectivos frente a Grover. No hay criptografía asimétrica en el formato, así que Shor no aplica.

---

## 3. Diseño criptográfico

### 3.1 Derivación

```
pw      = UTF-8( NFC(contraseña) )
ikm     = Argon2id(pw, sal, m, t, p, 32 B)      ó   PBKDF2-HMAC-SHA256(pw, sal, iter, 32 B)
hsalt   = SHA-256(fichero llave)  si hay llave,  si no  sal
k_enc   = HKDF-SHA256(ikm, salt=hsalt, info="CIPHER-v2/enc",    32 B)   → AES-256-GCM
k_comm  = HKDF-SHA256(ikm, salt=hsalt, info="CIPHER-v2/commit", 32 B)   → HMAC-SHA256
commit  = HMAC-SHA256(k_comm, cabecera[0:40])
```

Las claves de Web Crypto se crean con `extractable = false` y los buffers intermedios (`pw`, `ikm`) se sobrescriben con ceros en cuanto dejan de usarse.

| Perfil | KDF | Parámetros | Uso |
|---|---|---|---|
| Equilibrado (defecto) | Argon2id | 64 MiB · t=3 · p=4 | Segunda recomendación de RFC 9106 |
| Máximo | Argon2id | 256 MiB · t=4 · p=4 | Datos muy sensibles; varios segundos |
| Compatible | PBKDF2-SHA256 | 600 000 iter. | Navegadores sin WebAssembly (OWASP 2023) |

Argon2id procede de `hash-wasm` 4.12 (MIT), embebido. Su salida se verifica en cada arranque contra `argon2-cffi` (implementación C de referencia).

### 3.2 Compromiso de clave

AES-GCM no es *key-committing*: con esfuerzo se puede construir un texto cifrado que descifre bajo dos claves distintas. El HMAC de compromiso ata la cabecera a una única clave, y además permite responder «clave incorrecta» antes de tocar los datos — sin ambigüedad con «datos corruptos».

### 3.3 Cifrado por bloques (construcción tipo STREAM)

Contenido dividido en bloques de 2^`chunk_log2` bytes (1 MiB por defecto). Cada bloque se cifra con AES-256-GCM y:

```
nonce(i) = prefijo(7 B aleatorios) ‖ uint32_BE(i) ‖ marca(1 B)
           marca = 0x02 metadatos (i = 0) · 0x00 bloque intermedio · 0x01 último bloque
AAD      = cabecera completa (72 B)
```

Consecuencias: alterar un bloque rompe su etiqueta; intercambiar bloques rompe el contador; cortar el fichero en una frontera de bloque deja como «último» un bloque cifrado con marca 0x00 y su etiqueta falla. Un fichero vacío produce un único bloque final de 16 B. Prefijo de 56 bits + contador de 32 bits por fichero, con sal nueva cada vez: sin reutilización de nonce en la práctica.

---

## 4. Formato del fichero

### 4.1 Cabecera (72 bytes)

| Offset | Long. | Campo | Notas |
|--:|--:|---|---|
| 0 | 4 | magic | `42 43 50 48` = `"BCPH"` |
| 4 | 1 | versión | `0x02` |
| 5 | 1 | flags | bit 0 = requiere fichero llave; resto debe ser 0 |
| 6 | 1 | KDF | `1` PBKDF2-SHA256 · `2` Argon2id |
| 7 | 4 | p1 (u32 LE) | Argon2id: memoria en KiB · PBKDF2: iteraciones |
| 11 | 4 | p2 (u32 LE) | Argon2id: iteraciones t · PBKDF2: 0 |
| 15 | 1 | p3 | Argon2id: paralelismo p · PBKDF2: 0 |
| 16 | 1 | chunk_log2 | 12…24 (20 = 1 MiB) |
| 17 | 16 | sal | aleatoria |
| 33 | 7 | prefijo de nonce | aleatorio |
| 40 | 32 | compromiso | HMAC-SHA256(k_comm, bytes 0–39) |

### 4.2 Cuerpo

```
uint32_LE  longitud del bloque de metadatos cifrado (L)
L bytes    AES-GCM(k_enc, nonce(0, 0x02), JSON metadatos, AAD=cabecera)
n bloques  AES-GCM(k_enc, nonce(i, marca), contenido, AAD=cabecera)    i = 1…n
```

Metadatos (JSON UTF-8, cifrado): texto `{"t":"text","s":tamaño}`; fichero `{"t":"file","n":nombre,"m":mime,"d":fecha_ms,"s":tamaño}`. El tamaño se comprueba al final del descifrado.

**Sobrecoste:** 72 + 4 + metadatos (~60–250 B) + 16 B por MiB. Un fichero de 200 MB crece ≈ 3 KB.

### 4.3 Texto

El blob binario se codifica en Base64 con armadura:

```
-----BEGIN CIPHER MESSAGE-----
QkNQSAIAAgAAAQADAAAABBSS…   (líneas de 64 caracteres)
-----END CIPHER MESSAGE-----
```

Al pegarlo, la aplicación lo reconoce, muestra sus parámetros y pasa sola a «Desencriptar».

### 4.4 Validación al abrir

Antes de derivar la clave se rechaza: magic distinto, versión desconocida, flags desconocidos, Argon2id fuera de 8 MiB–1 GiB / t 1–20 / p 1–16, PBKDF2 fuera de 100 000–10 M, bloque fuera de 4 KiB–16 MiB. Así un fichero malicioso no puede bloquear el equipo pidiendo parámetros absurdos.

### 4.5 Compatibilidad v1

`BCPH` + `0x01` + iter (u32 LE) + sal (16) + IV (12) + un único AES-GCM sin AAD; clave PBKDF2 sin normalización NFC; en ficheros, nombre empaquetado como `u16 LE longitud ‖ nombre ‖ contenido`. Solo lectura: todo lo nuevo se cifra en v2.

---

## 5. Errores (y qué significan)

| Mensaje | Causa |
|---|---|
| Clave incorrecta (o cabecera manipulada) | El HMAC de compromiso no coincide. Los datos no se han tocado. |
| Clave o fichero llave incorrectos | Igual, en un blob que exige llave. |
| Falta el fichero llave | El flag de llave está activo y no se ha aportado. |
| Bloque i/n alterado, reordenado o truncado | La clave es buena pero ese bloque no es auténtico. |
| Metadatos alterados o corruptos | Falla el bloque 0. |
| Blob truncado / bloque final truncado | Faltan bytes al final. |
| Parámetros … fuera de rango / versión no soportada | Cabecera inválida o de una versión futura. |

En cualquier error **no se entrega nada**: en memoria se descartan los bloques; en modo carpeta se aborta el fichero temporal y se borra.

---

## 6. La aplicación (`cipher.html`)

### 6.1 Uso

1. Elige **Texto** o **Ficheros**. Soltar ficheros en cualquier parte de la página los añade.
2. **Encriptar / Desencriptar** se elige solo al detectar el contenido (puedes cambiarlo).
3. Clave + confirmación. **Generar frase segura** propone 7 palabras de la lista EFF (≈ 90 bits; ajustable de 5 a 12).
4. Opcional: **fichero llave** (muestra su huella SHA-256 para que puedas comprobar que es el mismo).
5. **Encriptar** (o Ctrl/⌘ + Enter). Esc o **Cancelar** detiene la operación.

### 6.2 Funciones

- **Lotes:** varios ficheros a la vez; cada uno con su barra, resultado o motivo de error; «Descargar todo».
- **Guardar en carpeta** (Chrome/Edge escritorio): escribe por bloques directamente en disco — sin límite práctico de tamaño. Los ficheros solo se confirman al terminar y verificarse.
- **Inspector:** muestra versión, KDF y si hace falta llave antes de descifrar.
- **Medidor de entropía** consciente de palabras de diccionario, patrones `Palabra123!`, años y secuencias. Bloqueo suave por debajo de 45 bits.
- **Bloquear** (botón) y **bloqueo automático** por inactividad (2/5/10/30 min): borra claves, llave, textos, resultados y URLs de descarga.
- **Portapapeles:** al copiar un texto descifrado se vacía a los 60 s (si la página tiene el foco).
- **Tema** claro/oscuro (sigue al sistema por defecto). Diseño adaptado a móvil.
- Preferencias **no secretas** (perfil, minutos de bloqueo, tema) en `localStorage`; nunca claves ni contenido.

### 6.3 Arquitectura

```
cipher.html
├─ CSP <meta>: default-src 'none'; script-src 'sha256-…'×3 'wasm-unsafe-eval'; worker-src blob:; connect-src 'none'
├─ <style>                         fuentes WOFF2 embebidas (Instrument Serif, JetBrains Mono)
├─ <script type=application/json>  vectores de autotest (generados con cipher.py)
├─ <script type=text/plain>        lista EFF (7 776 palabras)
├─ <script> hash-wasm (Argon2id)   ┐ se ejecutan en la página
├─ <script> CipherEngine           ┘ y se copian al Worker
├─ <script type=text/plain>        bucle del Worker
└─ <script> app                    interfaz, estado, destinos de salida
```

El Worker se crea desde un `Blob` con hash-wasm + motor + bucle. Control de flujo: como máximo 8 bloques en vuelo sin confirmar, de modo que la memoria no crece si el disco es más lento que el cifrado. Si el entorno no permite Workers, todo funciona igual en el hilo principal (el autotest indica cuál se usa).

Destinos: `MemorySink` (Blob de partes) o `DirSink` (File System Access API con `createWritable`, `abort()` en caso de error).

### 6.4 Autotest de arranque

Ocho comprobaciones con vectores calculados por la implementación Python (independiente): AES-256-GCM, PBKDF2-SHA256 (vector clásico «password»/«salt»/4096), HKDF-SHA256, Argon2id, descifrado completo de un contenedor v2, de uno v1, rechazo de manipulación y de clave incorrecta. Si algo falla, la aplicación se desactiva. Si solo falla WebAssembly, se limita al perfil PBKDF2 y lo avisa.

---

## 7. CLI de referencia (`cipher.py`)

```bash
pip install cryptography argon2-cffi

python3 cipher.py encrypt informe.pdf fotos.zip            # → informe.pdf.enc, fotos.zip.enc
python3 cipher.py encrypt informe.pdf --profile max --keyfile llave.jpg
python3 cipher.py decrypt informe.pdf.enc                   # restaura nombre y fecha originales
python3 cipher.py decrypt *.enc --keyfile llave.jpg -f     # -f sobrescribe
echo "secreto" | python3 cipher.py text-encrypt > msg.txt
python3 cipher.py text-decrypt < msg.txt
python3 cipher.py inspect informe.pdf.enc
```

Clave por teclado (con confirmación al cifrar), o `CIPHER_PASSWORD` / `--password-file` para scripts. Escritura atómica: fichero temporal en el mismo directorio, renombrado solo si todo verifica. Los nombres embebidos se sanean (sin rutas ni caracteres de control) para evitar *path traversal*.

**Recomendación:** guarda `cipher.py` junto a tus copias cifradas. Aunque dentro de diez años no exista el navegador actual, con Python y estas dos librerías podrás descifrar.

---

## 8. Pruebas

Automatizadas en `tests/` (`tests/run_all.sh`): `test_cli.py` cubre el formato y la CLI; `test_browser.py` usa Chromium con Playwright y comprueba la interoperabilidad con la implementación Python.

| Prueba | Resultado |
|---|---|
| Autotest 8/8 en Chromium 141 (Worker) y en hilo principal | ✓ |
| Texto ida y vuelta con Unicode (ñ, tildes, emoji) | ✓ |
| Python → navegador: 3,5 MB, vacío, exactamente 1 MiB, con llave + PBKDF2 | ✓ idénticos |
| Navegador → Python: 200 MB (cifrar ~7 s, descifrar ~2,5 s) | ✓ idénticos |
| Byte alterado en bloque 2 → «Bloque 2/4 alterado…» | ✓ |
| Truncado en frontera de bloque → detectado | ✓ |
| Byte alterado en la cabecera → «Clave incorrecta o cabecera manipulada» | ✓ |
| Fichero v1 de la versión anterior (nombre restaurado) | ✓ |
| Cancelación durante Argon2id 256 MiB, sin restos | ✓ |
| Lote de 3 ficheros, aviso de clave débil | ✓ |
| CSP: ninguna violación ni error en consola | ✓ |

---

## 9. Verificar tu copia

Cada versión publicada en *Releases* indica el SHA-256 de `cipher.html`. Compáralo con el de tu descarga:

```bash
sha256sum cipher.html            # Linux
shasum -a 256 cipher.html        # macOS
Get-FileHash cipher.html         # Windows PowerShell
```

También puedes reconstruirlo tú mismo desde el código fuente con `python3 build.py`: el script imprime la huella.
Para uso sensible, ábrelo como fichero local (`file://`) en lugar de desde una web: así ejecutas exactamente la copia que has verificado.

---

## 10. Límites conocidos

- **Sin «Guardar en carpeta»** (Firefox, Safari, móviles), el resultado se monta en memoria antes de descargarse: el límite práctico depende de la RAM (varios GB en escritorio, cientos de MB en móvil).
- **Argon2id en WASM** es más lento que el nativo; los parámetros están elegidos para que siga siendo cómodo en el navegador.
- **Un destinatario por clave:** no hay cifrado asimétrico ni varios destinatarios (para eso, `age` o PGP).
- **Sin firma de autoría:** cualquiera con la clave puede generar un blob válido.
- El medidor de entropía es **heurístico**; la única garantía real es una frase generada al azar.

---

## 11. Referencias

- RFC 9106 — Argon2 · RFC 5869 — HKDF · RFC 8018 — PBKDF2 · NIST SP 800-38D — GCM
- Hoang, Reyhanitabar, Rogaway, Vizár — *Online Authenticated-Encryption and its Nonce-Reuse Misuse-Resistance* (construcción STREAM)
- Albertini et al. — *How to Abuse and Fix Authenticated Encryption Without Key Commitment* (USENIX Security 2022)
- OWASP Password Storage Cheat Sheet · EFF Dice-Generated Passphrases · W3C Web Cryptography API
