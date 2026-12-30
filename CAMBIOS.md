# Cambios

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
