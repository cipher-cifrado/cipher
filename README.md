# Cipher

Cifra mensajes y ficheros sin que salgan de tu equipo. Es una sola página: no hay cuentas, ni servidores, ni nada que instalar.

### [Abrir Cipher](https://cipher-cifrado.github.io/cipher/)  o  [descargarlo](https://github.com/cipher-cifrado/cipher/releases/latest/download/cipher.html) y usarlo sin conexión

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/capturas/cifrado-uv.png">
  <img src="docs/capturas/cifrado.png" alt="Cipher después de cifrar unos ficheros: el nombre para guardarlos, la clave y su sello, una roseta de líneas finas como las de un billete">
</picture>

## Cómo se usa

1. **Escribe, pega o suelta** lo que quieras cifrar: un texto, ficheros, carpetas enteras.
2. **Ponle una clave**, o deja que Cipher cree una frase de seis palabras al azar.
3. Pulsa **Cifrar** y guarda el resultado.

Para abrirlo, suelta o pega ahí mismo lo cifrado y escribe la clave. Cipher se da cuenta solo de lo que tiene que hacer.

## Qué hay que guardar

- **La clave.** Sin ella no se puede abrir, y nadie puede recuperarla.
- **Lo cifrado:** el fichero `.enc` o el mensaje.
- **El fichero llave,** solo si usaste uno, sin ningún cambio.

Nada más. Las opciones, los nombres originales y las fechas van dentro. Si te preocupa olvidar la clave, activa el **código de recuperación** o imprime la **hoja de recuperación** al terminar.

## Mandárselo a alguien

| Qué | Cómo |
| --- | --- |
| Un texto | **Copiar enlace** o **Código QR**. Quien lo abra solo tiene que escribir la clave. |
| Ficheros, a alguien sin Cipher | **Crear un sobre**: un HTML que se abre con doble clic y pide la clave. |
| Ficheros, a alguien con Cipher | El `.enc` tal cual. |
| Que te lo manden a ti | Crea un **buzón** y reparte su enlace. Cualquiera puede cifrarte algo sin acordar ninguna clave, y solo tú lo abres. |

La clave, siempre por otro camino. Si va en el mismo mensaje, no protege nada.

## Copias cifradas de una carpeta

Tú sigues usando tu carpeta de siempre, sin cifrar. Cipher deja en otra una copia cifrada, por ejemplo en la que sincroniza Google Drive, OneDrive o Dropbox, con cada fichero en su propio `.enc`. Después solo cifra lo nuevo y lo que haya cambiado.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/capturas/copia-uv.png">
  <img src="docs/capturas/copia.png" alt="La copia cifrada de una carpeta: qué carpeta sigue sin cifrar y cuál está cifrada, el botón para actualizarla y la lista de ficheros">
</picture>

### Hacerla

En un ordenador, con Chrome o Edge:

1. En **Copias**, pulsa **Qué proteger** y elige la carpeta con tus ficheros. Tiene que estar fuera de la nube: si está dentro, se sube también sin cifrar.
2. Pulsa **Dónde dejarla** y elige otra, por ejemplo «Mi unidad» de Google Drive. Dentro se creará una que se llama «Copia de…», o como tú digas.
3. Escribe una clave, o deja que Cipher cree una frase, y pulsa **Hacer la copia**.
4. Al terminar, apunta la clave o imprime la hoja de recuperación.

Para ponerla al día, pulsa **Actualizar**. Si activas **Cifrar automáticamente lo nuevo**, lo hace sola mientras la tengas abierta.

### Verla en el móvil

1. En **Copias**, pulsa **Elegir la carpeta**.
2. En Android, abre el menú ☰ de la ventana que sale y toca tu nube, por ejemplo Drive. Entra en la carpeta «Copia de…», pulsa **Usar esta carpeta** y acepta el permiso que pide.
3. Escribe la clave de la copia.

Si la nube no deja elegir la carpeta, se pueden marcar sus ficheros. Y con **Guardar en este dispositivo**, la copia queda en el móvil, cifrada, y se abre también sin conexión.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/capturas/movil-uv.png">
  <img src="docs/capturas/movil.png" alt="En el móvil: los pasos para elegir la carpeta de la copia, las fotos de una de sus carpetas en miniatura y una de ellas abierta">
</picture>

### Lo que conviene saber

- **No se pierde nada sin preguntar.** Lo que borras de tu carpeta sigue en la copia, y puede volver a su sitio. Si un fichero cambia, o llega otro con el mismo nombre, se guarda también el de antes.
- **Sigue a tus ficheros.** Si los mueves o les cambias el nombre, en la copia también cambian, sin volver a cifrarlos.
- **Se ve sin sacarlo.** Fotos en miniatura y en grande, carpetas y un buscador por nombre, tipo y fecha. Se descifra en memoria solo lo que miras.
- **Dice la verdad.** Si algo falta o no se ha podido copiar, lo dice el título, y lo recuerda la próxima vez. «Comparar con tu carpeta» mira los ficheros enteros, no solo su tamaño y su fecha.
- **Si la nube va con retraso, no escribe.** Ante una copia atrasada o sin su índice, pregunta antes de cambiar nada.
- **No debe ser tu única copia** de algo que no puedas perder.
- Los nombres van ocultos, salvo el de la carpeta de la copia, que puedes cambiar. Para encontrar un fichero, búscalo en la copia abierta.
- Puedes tener varias copias, cambiarles la clave y mover las carpetas de sitio.
- Lo que elimines se borra también de tu carpeta original, siempre preguntando.
- Hacer copias necesita Chrome o Edge en un ordenador. Verlas, no: también se puede con Firefox, con Safari y en el móvil.
- Los accesos directos de Windows no se copian: el navegador no deja leerlos.
- El fichero descargado no recuerda tus copias; la web y la aplicación instalada, sí. [Por qué](docs/SEGURIDAD.md#la-web-o-el-fichero).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/capturas/galeria-uv.png">
  <img src="docs/capturas/galeria.png" alt="Las fotos de una copia cifrada, en miniatura y separadas por meses, con el buscador y los filtros encima">
</picture>

La **Ayuda** de la propia aplicación tiene los pasos de todo lo demás: recuperar ficheros, mandar algo cifrado, recibir con un buzón, instalarla…

## Qué protección da

- **AES-256-GCM**, y en el nivel máximo, además, **ChaCha20-Poly1305** por encima con otra clave.
- **Argon2id** con 256 MiB de memoria por intento: probar claves en masa sale carísimo.
- **X25519 y ML-KEM-768** combinados en los buzones, preparados para ordenadores cuánticos.
- Se detecta **cualquier cambio**: un solo bit alterado, trozos movidos o un fichero cortado.
- Los nombres, las fechas, cuántos ficheros hay y el tamaño exacto **no se ven**.
- La página **tiene prohibido conectarse** a ningún sitio y ejecutar código que no sea suyo. Lo hace cumplir el navegador.
- Después de cifrar, **vuelve a abrir el resultado** para comprobar que está bien.
- Hay **dos implementaciones independientes** (el navegador y `cipher.py`) que se comprueban entre sí.

Con qué está cifrada cada cosa se ve también en la aplicación. De qué no protege, y por qué cada cosa es como es: [docs/SEGURIDAD.md](docs/SEGURIDAD.md). Cómo avisar de un fallo: [SECURITY.md](SECURITY.md). El formato completo: [docs/FORMATO.md](docs/FORMATO.md).

## Preguntas frecuentes

**¿Se puede instalar?** Sí. En la web, con Chrome o Edge, elige «Instalar»: queda con su icono, funciona sin conexión y abre los `.enc` con doble clic. En el móvil también aparece en el menú «Compartir». Y si prefieres un solo fichero, descarga `cipher.html` y guárdalo donde quieras.

**¿Abre lo que cifré con versiones anteriores?** Sí, todo. Al revés no: lo cifrado con la 2.0 no se abre con la 1.0. Si guardaste copias de `cipher.html` en otros sitios, actualízalas. Lo nuevo está en [CAMBIOS.md](CAMBIOS.md).

**¿Hay límite de tamaño?** En la práctica, no con Chrome y Edge de escritorio, que escriben directamente en el disco. En los demás navegadores depende de la memoria: varios GB en un ordenador y unos cientos de MB en un móvil.

**¿Qué son esos dibujos?** Cada cosa cifrada lleva su sello, una roseta como las de los billetes que sale de su identificador. Si dos personas ven el mismo, tienen el mismo fichero.

**¿Y si un día no existe esta aplicación?** Guarda `cipher.py` junto a tus copias. Con Python abre lo mismo.

## Desde la terminal

`cipher.py` hace lo mismo que la página y solo necesita `pip install cryptography`. En Windows hay también un ejecutable que no necesita Python, en [Releases](https://github.com/cipher-cifrado/cipher/releases).

```bash
python3 cipher.py encrypt informe.pdf                      # informe.pdf.enc
python3 cipher.py encrypt Fotos notas.txt -o copia.enc     # todo junto
python3 cipher.py decrypt copia.enc -o salida
python3 cipher.py decrypt "Copia de Fotos" -o salida      # recuperar la copia de una carpeta
python3 cipher.py list copia.enc                           # qué hay dentro
python3 cipher.py verify *.enc                             # ¿siguen enteros?
python3 cipher.py verify "Copia de Fotos"                 # ¿y está todo lo que dice el índice?
python3 cipher.py rekey copia.enc                          # cambiar la clave
echo "secreto" | python3 cipher.py text-encrypt
python3 cipher.py mailbox-new "Mi nombre"                  # crear un buzón
python3 cipher.py licenses                                 # licencias, también las de lo que lleva dentro el ejecutable
```

La clave se pide por teclado. Para programarlo, usa la variable `CIPHER_PASSWORD` o `--password-file`. Si le das varios ficheros y alguno está dañado, sigue con los demás y al final dice cuál es. Termina con 0 si todo ha ido bien, con 1 si algo ha fallado y con 3 si a una copia le falta algún fichero.

## Licencia

[MIT](LICENSE) © 2026 Rafael Karino Arillo ([rkarillo-tech](https://github.com/rkarillo-tech)). Puedes usarlo, copiarlo, modificarlo y distribuirlo, también con fines comerciales, si conservas el aviso. Se ofrece tal cual, sin garantía. Lleva dentro el trabajo de otras personas: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Para desarrolladores

```
build.py           une src/ y vendor/ en cipher.html e index.html, sin dependencias y siempre con los mismos bytes
cipher.py          segunda implementación y herramienta de terminal
src/engine.js      motor: formato v3 y lectura de v1 y v2
src/worker.js      el motor en segundo plano
src/guilloche.js   los sellos
src/comun/         piezas que comparten la aplicación y los sobres
src/app/           la aplicación, por orden de carga
src/ayuda.html     los textos de la Ayuda
src/sobre/         la pantalla de los sobres
src/web.js, sw.js, manifest.webmanifest   solo para la versión de la web
vendor/            bibliotecas, letra y listas, con sus licencias (se regeneran con tools/)
tests/             pruebas del formato, de la terminal y de la aplicación en tres navegadores
```

```bash
python3 build.py
pip install cryptography playwright && playwright install
tests/todo.sh                    # o tests/todo.sh firefox webkit
```
