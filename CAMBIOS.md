# Cambios

## 2.7.2

Arreglos, casi todos en `cipher.py`, a partir de una revisión del cifrado. No se ha encontrado ningún fallo en él: lo que ya tengas cifrado vale tal como está, y el formato no cambia.

- **El fichero llave no puede estar vacío.** La terminal lo aceptaba, aunque no protege nada y la aplicación no lo admite. Tampoco puede pasar de 500 MB. Lo que ya se cifró así se sigue abriendo con `cipher.py`.
- **El nombre de un buzón tiene un máximo** de 200 letras, o menos si llevan tildes. Con uno más largo, la terminal daba un enlace que nadie podía usar. Si ya tienes un buzón así, ábrelo en la aplicación y te dará un enlace que sirve.
- **Un fichero hecho a propósito para estropear la lectura** ya no impide mirar los que vienen detrás.
- **El cálculo que puede pedir un fichero tiene un tope.** Uno malicioso podía tener el equipo ocupado cerca de una hora, tanto en la aplicación como en la terminal. Ahora, en un equipo normal, menos de un minuto.
- La aplicación y `cipher.py` aceptan y rechazan lo mismo, también con ficheros que no ha escrito Cipher. Hay pruebas nuevas que lo comprueban.
- En Linux se pueden cifrar ficheros con nombres que no son texto válido.
- En la aplicación, un fichero llave grande ya no se carga entero en la memoria.
- El formato y la seguridad están mejor explicados: los límites, qué pasa si falta memoria y qué se comprueba al abrir.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.7.1

Arreglos en las copias, a partir de una segunda revisión. Las que ya tengas valen tal como están, y el formato no cambia.

- **Un fichero llamado `indice anterior` ya no choca con el índice de respaldo** de la 2.7.0. Pasaba solo con los nombres a la vista, y se podía perder si después se borraba el original. Las copias que tengan ese sitio ocupado se arreglan solas al actualizarlas.
- **Antes de eliminar un original se compara entero con su copia.** Si no son iguales, no se borra, aunque coincidan el tamaño y la fecha.
- **Si se pierde la última versión de un fichero y queda una anterior,** el aviso sigue ahí hasta que lo quites.
- **Si el índice desaparece o vuelve atrás con la copia abierta,** Cipher deja de escribir y pregunta. Antes solo lo miraba al abrirla.
- **Lo guardado en el móvil** se entera también de los cambios que no varían ni el tamaño ni la fecha.
- Si se usa el índice de la vez anterior, dice de cuándo es. Y avisa si no ha podido guardarlo.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.7.0

Copias más fiables. Corrige lo que salió al revisar la 2.6.1. Las copias que ya tengas valen tal como están, y el formato no cambia.

### Copias

- **No se elimina lo que no has visto.** Si un fichero cambia mientras lees la pregunta, no se toca. Antes se perdía la versión nueva.
- **«Copia al día» solo si lo está.** Si falta un fichero o no se ha podido leer, lo dicen el título, la lista de copias y la vigilancia, y se recuerda la próxima vez que la abras.
- **«Comparar con tu carpeta»** lee los ficheros enteros. Encuentra los que han cambiado sin cambiar de tamaño ni de fecha, como los contenedores de VeraCrypt.
- **Si la nube va con retraso, no escribe.** Ante una copia más antigua que la última que hiciste, o sin su índice, puedes ver lo que hay, pero no cambia nada hasta que lo digas.
- **Guarda también el índice de la vez anterior.** Si el otro se pierde, los ficheros que habías movido siguen en su sitio.
- **La carpeta de la copia puede llamarse como quieras,** para que su nombre no diga nada en la nube.

### En el móvil y en la web

- Si al poner al día la copia guardada en el móvil no llega algún fichero, se queda el que ya tenías.
- Si el servidor de la web falla, se abre la última versión que se vio en vez de su página de error.
- «Compartir» acepta ficheros vacíos, no mezcla dos envíos y avisa si uno se pierde.

### En la terminal

- `verify` y `decrypt` dicen qué falta en una copia, y terminan con el código 3.
- Al repetir una recuperación, compara el contenido de lo que ya hay. Antes le bastaban el tamaño y la fecha.

### Cómo se publica

- Una versión se publica solo si pasan todas las pruebas en los tres navegadores, está el ejecutable y cada fichero tiene su certificado de procedencia.
- Las herramientas que se usan al publicar van fijadas por su huella.
- Los fallos de seguridad se pueden avisar en privado: está en `SECURITY.md`.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.6.1

Arregla las miniaturas que no salían al ver en el móvil una copia que está en la nube. Las copias que ya tengas valen tal como están.

- **La que falla se vuelve a pedir** mientras siga en pantalla. Antes se daba por perdida hasta cerrar la copia.
- **La que no contesta deja pasar a las demás.** Antes, si se atascaban unas pocas, ya no salía ninguna más.
- **Se ve cuáles están de camino:** una raya se mueve en su hueco.
- La Ayuda explica cómo van saliendo, en «Ver una copia en el móvil o en la tableta».

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python. Solo cambia el número de versión.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.6.0

Las copias se abren en el móvil eligiendo su carpeta, y se pueden guardar en él. La Ayuda va ahora paso a paso. Las copias que ya tengas valen tal como están.

### En el móvil

- **Elegir la carpeta de la copia.** Con Chrome, Edge o Firefox en Android, y con Safari en el iPad y el iPhone, si están actualizados. Hasta ahora había que marcar los ficheros uno a uno, porque los navegadores del móvil no dejaban otra cosa. En Android puede ser también una de Google Drive, si tienes su aplicación al día.
- **La recuerda.** En Chrome, la próxima vez sale en «Tus copias» y basta con la clave.
- **Guardar en este dispositivo.** La copia entera, cifrada como está. Se abre solo con su clave, también sin conexión, y con «Poner al día» trae lo que haya cambiado.
- **Primero, lo que hay dentro.** Al abrirla se ven enseguida las carpetas, el buscador y las fotos. Lo demás queda debajo.
- **El botón de atrás** de Android sube de carpeta, en vez de salir de la página y cerrar la copia.
- También se puede elegir una carpeta entera para cifrarla.
- Los ficheros se leen de una vez, y no a trozos, para no depender de cómo los dé la aplicación de la nube.

### En el ordenador

- **Firefox y Safari** abren una copia desde la propia pantalla «Copias», y piden allí la clave.
- Si sueltas «indice.enc» en «Cifrar o abrir», la copia se abre en «Copias».

### La Ayuda

- Ordenada por lo que se quiere hacer, y con los pasos numerados: cifrar, abrir, hacer una copia, recuperar, verla en el móvil, mandar algo a alguien, instalarla.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.5.2

- La web pide a los buscadores, como Google, que no la incluyan en sus resultados. Lo demás es igual que en la 2.5.1: si usas el fichero descargado, no hace falta cambiarlo.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.5.1

Cipher tiene dirección propia: **https://cipher-cifrado.github.io/cipher/**

- Antes la compartía con otras páginas, y para el navegador eran una sola. Un fallo en otra podía llegar a las carpetas a las que Cipher tiene permiso. Ahora no.
- La dirección anterior ya no se usa. Si tenías la aplicación instalada, desinstálala e instálala desde la nueva.
- Tus copias, con sus claves, siguen valiendo. El navegador no las recuerda en la dirección nueva: ábrelas una vez con «Abrir una copia» y elige otra vez la carpeta original.
- Si guardabas un buzón en el navegador, vuelve a abrirlo con su fichero.
- Lo demás es igual que en la 2.5.0.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.5.0

Las copias siguen a tus ficheros cuando los mueves, y lo que borras puede volver a su sitio. El visor amplía las fotos, y se ve con qué está cifrada cada cosa. Las copias que ya tengas valen tal como están.

### En las copias

- **Si mueves un fichero o le cambias el nombre, la copia lo sigue.** Hasta ahora lo cifraba otra vez y se quedaba con los dos. Ahora comprueba que es el mismo, byte a byte, y solo cambia dónde está.
- **Recuperar en su sitio.** Lo que hayas borrado de tu carpeta puede volver a donde estaba. Lo que ya esté ahí no se toca. También puedes dejarlo en otra carpeta, como antes.
- **Eliminar es más seguro en Windows.** Si cambiabas solo las mayúsculas de un nombre y después eliminabas de la copia el antiguo, se borraba también el fichero bueno de tu carpeta.
- **Con la copia abierta en dos pestañas,** si cambiabas la clave en una y eliminabas algo en la otra, el índice volvía a la clave antigua. Ahora lo detecta y no toca nada.

### En el visor

- **Ampliar.** Con la rueda, con doble clic, con el botón o con las teclas + y −. En el móvil, con dos dedos o con dos toques.
- **Pasar con el dedo** de una foto a otra. En el móvil, el visor ocupa toda la pantalla y tiene los botones abajo.
- **Al eliminar una foto sigue abierto** en la siguiente.

### Lo demás

- **Con qué está cifrado.** Se ve al cifrar, al abrir y en las copias: AES-256-GCM, Argon2id y, en su caso, los demás. En lo ya cifrado es lo que lleva escrito cada fichero. También sale en la hoja de recuperación.
- **Lo que guardas se suelta de la memoria al minuto.** Antes se quedaba en ella, sin cifrar, hasta cerrar la página o pulsar «Borrar todo», aunque cerrases la copia. Con lo que veías sin guardar pasaba lo mismo.
- `cipher-windows.exe` lleva dentro las licencias de Python y de lo demás que usa: `cipher-windows.exe licenses`.

### Lo que conviene saber

- Si tienes `cipher.html` o `cipher.py` guardados en algún sitio, actualízalos: los anteriores no entienden una copia con ficheros movidos.
- El `.enc` de un fichero movido lleva dentro el nombre que tenía al cifrarlo. El de ahora está en `indice.enc`. Si lo abres suelto, o si se pierde el índice, saldrá con el de antes.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.4.0

Eliminar ficheros desde Cipher y ver las fotos de una copia en el móvil. Las copias que ya tengas valen tal como están.

### En una copia

- **Eliminar.** Con la papelera de cada fichero, o desde el visor. Si sigue en tu carpeta, se borra de los dos sitios, porque si no volvería a copiarse. Antes pregunta, y avisa si es lo último que te queda o si lo has cambiado desde la última copia.
- **Elegir varios** para recuperarlos o eliminarlos de una vez, también carpetas enteras.
- **No deja recuperar dentro de una copia cifrada**, donde acabarían en la nube sin cifrar. Si eliges la carpeta que la contiene, pregunta.

### En el móvil

- **Miniaturas y visor.** Elige a la vez «indice.enc» y los ficheros de la copia, por ejemplo desde Google Drive, y verás sus nombres, sus carpetas y las fotos en pequeño. Cada fichero se lee cuando hace falta.
- **Instalar.** Un botón a la vista. En el iPhone explica los pasos.
- En Android ya no ofrece hacer copias: si se corta una escritura, el fichero podría quedar a medias. Se hacen desde el ordenador.

### Lo demás

- Al abrir un cifrado con varias fotos, también salen en miniatura, con sus carpetas y el buscador.
- Firefox y Safari, en el ordenador, abren una copia eligiendo su carpeta.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.3.0

Ver lo que hay en una copia sin sacarlo de ella. Las copias que ya tengas valen tal como están.

- **Miniaturas.** Las fotos y los vídeos cortos de una copia se ven en pequeño. Al tocar uno se abre entero, y con las flechas pasas al siguiente. Cipher no guarda nada en el disco.
- **Carpetas.** Se entra y se sale de ellas como en el explorador de Windows, y se puede recuperar solo una.
- **Buscador.** Está siempre, aunque haya pocos ficheros. Además del nombre, filtra por tipo (fotos, vídeos, música, documentos) y por fecha: un año, un mes o entre dos días. Lo que encuentres se puede recuperar de una vez.
- **Orden** por nombre, por fecha o por tamaño. Por fecha, separado por meses.
- **Sin tope de 100 ficheros.** Salen todos, según vas bajando.
- El índice abierto suelto, por ejemplo en el móvil, tiene también carpetas y buscador.

### Lo que conviene saber

- Las miniaturas salen de los ficheros cifrados. Si la copia está en la nube y no la tienes en tu ordenador, se irán descargando los que mires.
- No hay miniatura de los ficheros de más de 40 MB ni de los formatos que el navegador no entiende, como las fotos HEIC del iPhone.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.

## 2.2.0

Una revisión a fondo, sobre todo de las copias de carpetas. **Si usas las copias, actualiza:** arregla tres casos en los que se podía perder algo o quedar a la vista.

### Arreglos importantes

- **Otro fichero con el mismo nombre ya no machaca al anterior.** Si vaciabas la carpeta y más tarde metías otra «factura.pdf», la copia se quedaba solo con la última. Ahora guarda las dos.
- **El fichero descargado ya no recuerda las carpetas de tus copias.** Los navegadores comparten ese recuerdo entre todas las páginas abiertas desde el disco, y otra página guardada en tu ordenador podía leer tu carpeta mientras tenías Cipher abierto. En la web no pasaba, y ahí se siguen recordando.
- **Un `.txt` que llevaba dentro un mensaje cifrado** perdía el resto del texto al volver a cifrarlo. Ahora va entero.

### Copias de carpetas

- **Cifrar automáticamente lo nuevo.** Si lo activas, lo que metas en tu carpeta se cifra solo a los pocos segundos, mientras tengas la copia abierta.
- **Versiones anteriores.** Si un fichero cambia, la copia guarda también cómo estaba antes. Lo tienes en el reloj, al lado de su nombre.
- **Cambiar la clave** de la copia entera. Si se corta a medias, se puede terminar después.
- Se ve de un vistazo qué carpeta sigue sin cifrar y cuál es la cifrada, y se puede cambiar la original si la has movido.
- Lo que ya solo está en la copia se puede recuperar aparte. Antes de borrarlo, avisa de que podría ser lo único que te queda.
- Al recuperar, todo va a una carpeta nueva en vez de mezclarse con lo que hubiera.
- Si te equivocas de clave, la vuelve a pedir en vez de empezar de cero.
- Una carpeta que no se deja leer ya no para la copia entera. Si otro programa tiene cogido un fichero, insiste.
- Avisa si falta algo en la copia, o si es más antigua que la última que hiciste.
- El código de recuperación se enseña antes de empezar: una copia larga podía borrarlo de la pantalla sin que lo vieras.

### Lo demás

- Los ficheros cuyo nombre empieza por un punto, como `.env`, ya no lo pierden al recuperarlos.
- Al cambiar la clave de algo que tenía fichero llave, sigue haciendo falta. Antes dejaba de pedirse sin avisar.
- Cipher avisa un minuto antes de borrar la pantalla, explica al volver por qué la ha borrado y no la borra a mitad de un vídeo.
- Si lo que acabas de cifrar no está guardado, pregunta antes de cerrarlo.
- Lo del portapapeles se cuenta como es: solo se vacía si la página sigue delante.
- El sello y el buzón se explican mejor.
- `cipher.py`: si un fichero está dañado, saca los demás y dice cuál es. Recupera también las versiones anteriores y no se atasca con lo que ya estaba recuperado.

### Qué descargar

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.
- `SHA256SUMS.txt`: las huellas, para comprobar que tu copia es buena.

## 2.1.0

### Copias cifradas de una carpeta

Una pantalla nueva, «Copias». Eliges una carpeta tuya y otra donde dejar la copia, por ejemplo la de Google Drive en tu ordenador. Cipher deja allí cada fichero cifrado, y las siguientes veces solo cifra lo nuevo y lo que haya cambiado.

- Se pone al día cuando pulsas «Actualizar»; no ocurre solo.
- Los nombres de los ficheros van ocultos, salvo que prefieras verlos.
- Nunca borra nada de la copia sin preguntar.
- Puedes buscar un fichero, verlo, recuperarlo todo o comprobar que la copia está bien.
- Si se corta a medias, sigue por donde iba. Si se pierde el índice, lo rehace.
- Hace falta Chrome o Edge en un ordenador. Para abrir los ficheros sirve cualquier navegador, también el del móvil.
- `cipher.py decrypt CARPETA -o salida` recupera una copia entera sin el navegador.

### Arreglos

- Si cifrar algo muy grande tardaba más que el tiempo de borrado automático, el resultado desaparecía nada más terminar.

## 2.0.0

Cipher por dentro y por fuera es otro. Sigue abriendo todo lo que cifraste con versiones anteriores.

**Al revés no funciona:** lo que cifres con la 2.0 no se abre con la 1.0. Si guardaste copias de `cipher.html` en otros sitios, actualízalas.

### Más fácil

- Una sola pantalla. Escribes, pegas o sueltas lo que sea, y Cipher sabe si tiene que cifrarlo o abrirlo.
- Varios ficheros y carpetas enteras, con una nota si quieres, en un solo `.enc`.
- Fotos, vídeos, PDF y textos se pueden ver sin guardarlos.
- «Modificar y volver a cifrar», con la misma clave.
- Se puede instalar desde la web con Chrome o Edge: funciona sin conexión, abre los `.enc` con doble clic y aparece en el menú «Compartir» del móvil.

### Para mandar cosas

- **Enlaces y códigos QR** para los mensajes.
- **Sobres**: un solo fichero que se abre con doble clic, para quien no tiene Cipher.
- **Buzones**: un enlace con el que cualquiera puede cifrarte algo sin acordar ninguna clave.

### Para no perder nada

- Código de recuperación, por si olvidas la clave.
- Hoja de recuperación para imprimir.
- Cambiar la clave sin volver a cifrar.
- Después de cifrar, Cipher vuelve a abrir el resultado y lo comprueba.

### Más protección

- Cada intento de adivinar la clave cuesta cuatro veces más memoria que antes: 256 MiB.
- Ya no se ve el tamaño exacto, ni cuántos ficheros hay.
- Nivel máximo con dos cifrados distintos, uno dentro del otro.
- Los buzones están preparados para ordenadores cuánticos.
- Un medidor de claves que conoce las contraseñas, los nombres y las palabras más usadas en español.

### Los ficheros de esta versión

- `cipher.html`: la aplicación. Guárdala donde quieras y ábrela con el navegador.
- `cipher.py`: lo mismo desde la terminal, con Python.
- `cipher-windows.exe`: `cipher.py` para Windows, sin necesidad de Python. No está firmado, así que Windows avisará de que no conoce a su autor.
- `SHA256SUMS.txt`: las huellas, para comprobar que tu copia es buena.

## 1.0.1

- La licencia completa se lee dentro de la aplicación.
- Icono en la pestaña del navegador.

## 1.0.0

- Primera versión pública: textos y ficheros con AES-256-GCM y Argon2id en un solo HTML.
