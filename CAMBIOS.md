# Cambios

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
