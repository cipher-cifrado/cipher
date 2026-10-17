# Cipher

Cifra **textos y ficheros** con el nivel más alto disponible en un navegador, en **un único archivo HTML**.
Se abre con doble clic, funciona **sin conexión a internet y sin servidor**, y nada sale de tu equipo.

### ⬇️ [Descargar la última versión](https://github.com/rkarillo-tech/cipher/releases/latest/download/cipher.html) · [Abrir en el navegador](https://rkarillo-tech.github.io/cipher/)

> Guarda el archivo donde quieras y ábrelo con Chrome, Edge, Firefox o Safari. No hay que instalar nada.
> Todas las versiones están en [Releases](https://github.com/rkarillo-tech/cipher/releases).

## Qué hace

| | |
| --- | --- |
| **Cifrado** | AES-256-GCM autenticado, por bloques de 1 MiB: detecta cualquier byte alterado, bloques reordenados o ficheros recortados |
| **Clave** | Derivada con Argon2id (64 MiB, resistente a GPU), con aviso inmediato si es incorrecta |
| **Texto** | Devuelve un bloque `-----BEGIN CIPHER MESSAGE-----` para pegar en un correo, una nota o un chat |
| **Ficheros** | Cualquier tipo y tamaño, varios a la vez; el nombre original viaja cifrado y se restaura al descifrar |
| **Ayudas** | Generador de frases seguras, medidor de fortaleza, fichero llave opcional como segundo factor |
| **Privacidad** | Sin red (lo impide la propia página), bloqueo por inactividad, limpieza del portapapeles |
| **Fiabilidad** | Autotest criptográfico en cada arranque e implementación independiente en Python |

## Cómo se usa

1. **Texto** o **Ficheros**: elige qué vas a cifrar. Puedes soltar ficheros en cualquier parte de la página.
2. **Encriptar / Desencriptar** se elige solo al detectar lo que pegas o arrastras.
3. Escribe la **clave** (dos veces al cifrar) o pulsa **Generar frase segura**.
4. Pulsa el botón. Obtendrás el bloque de texto o el fichero `.enc`.

Para descifrar, pega el bloque o arrastra el `.enc`, escribe la misma clave y pulsa **Desencriptar**.

## Qué tienes que guardar

| Imprescindible | No hace falta recordar |
| --- | --- |
| La **clave** | Algoritmo, perfil y parámetros (van dentro del fichero) |
| El **fichero llave**, sin modificar, si usaste uno | El nombre original del fichero |
| El **.enc** o el bloque cifrado | Las opciones de sesión |

**Sin la clave (y el fichero llave, si lo usaste) los datos son irrecuperables.** No existe «olvidé mi contraseña».
Un fichero llave deja de servir si cambia un solo byte: no lo edites ni lo envíes por apps que recompriman fotos.

## Preguntas frecuentes

**¿Necesito internet?** No. Solo para descargar el archivo la primera vez.

**¿Necesito Python?** No. `cipher.py` es opcional: sirve para cifrar desde la terminal y como plan B para
descifrar sin navegador. Guárdalo junto a tus copias cifradas.

**¿Funciona en el móvil?** Sí. Con ficheros muy grandes el límite lo marca la memoria del dispositivo.

**¿Puedo abrir lo cifrado con versiones anteriores?** Esta versión abre también el formato v1.

**¿Puedo usarlo, modificarlo o compartirlo?** Sí, con licencia MIT (ver abajo).

**¿Hay soporte?** Es un proyecto personal que se comparte tal cual, sin garantía.

## Línea de comandos (opcional)

```bash
pip install cryptography argon2-cffi

python3 cipher.py encrypt informe.pdf              # → informe.pdf.enc
python3 cipher.py decrypt informe.pdf.enc          # → informe.pdf
python3 cipher.py encrypt *.jpg --keyfile llave.png --profile max
echo "secreto" | python3 cipher.py text-encrypt > mensaje.txt
python3 cipher.py text-decrypt < mensaje.txt
python3 cipher.py inspect informe.pdf.enc
```

La clave se pide por teclado; para scripts, usa `CIPHER_PASSWORD` o `--password-file`.

## Licencia

[MIT](LICENSE) © 2026 Rafael Karino Arillo ([rkarillo-tech](https://github.com/rkarillo-tech)).
Puedes usarlo, copiarlo, modificarlo y distribuirlo libremente, manteniendo el aviso de autoría.
Componentes de terceros incluidos: ver [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## Para desarrolladores

El HTML se genera a partir de `src/` y `vendor/` con un script sin dependencias.
La especificación completa del formato y del diseño criptográfico está en [docs/FORMATO.md](docs/FORMATO.md).

```
build.py              Une las piezas en cipher.html, añade versión y aviso, y calcula la CSP
VERSION               Número de versión
cipher.py             Implementación de referencia en Python (CLI), compatible byte a byte
src/template.html     Plantilla con estilos y marcadores {{...}}
src/engine.js         Motor criptográfico (formato v2, lectura v1, autotest)
src/worker.js         Bucle del Web Worker con control de flujo
src/app.js            Interfaz
src/kat.json          Vectores de prueba conocidos (generados con tools/gen_kat.py)
vendor/               Argon2id (hash-wasm), fuentes y lista de palabras EFF, con sus licencias
assets/               Icono (icon.svg y sus PNG, generados con tools/gen_icons.py)
tests/                Pruebas de la CLI y de extremo a extremo con Playwright
```

**Principios:** un solo archivo y cero conexiones; CSP generada al construir (`connect-src 'none'` y solo
los scripts propios, identificados por su huella SHA-256); claves no extraíbles en Web Crypto; nada se
entrega si la verificación falla; dos implementaciones independientes que se comprueban entre sí.

```bash
python3 build.py                                   # genera cipher.html
python3 -m pip install playwright cryptography argon2-cffi
python3 -m playwright install chromium
tests/run_all.sh                                   # todas las pruebas
```
