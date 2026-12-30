# Seguridad

De qué protege Cipher, de qué no, y por qué está hecho así.

## De qué protege

Alguien consigue lo que has cifrado: un disco perdido, una cuenta de correo robada, la nube de un tercero. Sin la clave:

- No puede leer el contenido, ni los nombres de los ficheros, ni cuántos hay, ni sus fechas.
- Del tamaño solo sabe una aproximación.
- No puede cambiar nada sin que se note al abrirlo.
- Para adivinar la clave tiene que gastar 256 MiB de memoria y un buen rato de cálculo **por cada intento**.

## De qué no protege

- **De una clave fácil.** Es lo que más importa, con diferencia. Con Argon2id, un millón de intentos por segundo exige una instalación enorme, pero «madrid2024» cae a la primera. Una frase de seis palabras elegidas por Cipher son 65,7 bits: a ese ritmo, casi un millón de años.
- **De un equipo comprometido.** Un programa que lee el teclado o la pantalla lo ve todo antes de cifrarlo. Una extensión del navegador con permiso para leer páginas, también: para lo delicado, usa una ventana de incógnito, donde no suelen estar activas, o `cipher.py`.
- **Del original.** Sigue en el disco, en la papelera o en la copia automática de la nube hasta que lo borres.
- **De lo que queda a la vista:** que existe algo cifrado con Cipher, el nombre del `.enc` y su fecha.
- **De que te lo pidan.** No hay contenido oculto ni «clave falsa».
- **De un sobre falso.** Un sobre es una página web, y quien lo manda podría haberla cambiado para quedarse con la clave. Si dudas, suéltalo en Cipher en vez de abrirlo directamente: solo se usará el contenido cifrado.
- **De no saber quién escribe a tu buzón.** Cualquiera que tenga el enlace puede cifrar algo para ti y poner el nombre que quiera.

## Decisiones

**Argon2id con 256 MiB, 3 pasadas y 1 carril.** Está muy por encima del mínimo de OWASP y tarda alrededor de un segundo en un portátil. Un solo carril porque el navegador calcula en un solo hilo: con más, quien ataca con muchos núcleos ganaría tiempo y tú no. Si un dispositivo no tiene memoria suficiente al cifrar, Cipher baja a la mitad y lo dice.

**Una clave interna por fichero.** Permite tener varias formas de abrirlo y cambiar la clave de un fichero de varios GB en un segundo. A cambio, quien ya hubiera abierto el fichero con la clave antigua podría haberse quedado la interna. Por eso, si la clave se ha filtrado, es mejor «Modificar y volver a cifrar» que «Cambiar la clave».

**Dos cifrados en el nivel máximo.** AES-256-GCM no tiene ningún ataque conocido. El segundo es para quien no quiera depender de uno solo en algo que tenga que aguantar décadas. Las claves de los dos son independientes, así que no se debilitan entre sí.

**Buzones híbridos.** ML-KEM-768 resiste a los ordenadores cuánticos, pero es reciente; X25519 lleva mucho más tiempo a prueba, pero no los resistiría. Combinados hay que romper los dos. El cifrado con clave no tiene este problema: a AES-256 y Argon2id un ordenador cuántico apenas les afecta.

**Firma de la cabecera.** AES-GCM permite construir un mensaje que se abra con dos claves y dé cosas distintas. La firma lo impide.

**Primero el último bloque.** Así un fichero a medio descargar se detecta al momento, y no después de sacar la mitad del contenido.

**El sello no es un secreto ni una firma.** Sale de un identificador público. Sirve para no confundirse de fichero. Que nadie lo ha tocado lo garantiza el cifrado, no el dibujo. En los buzones sí es la forma de comprobar que el enlace es auténtico: compara sus 16 cifras con su dueño por otro camino, por ejemplo por teléfono.

**Copias de una carpeta.** Quien vea la copia sabe cuántos ficheros hay, su tamaño aproximado y cuáles cambian, pero no qué son. El índice lleva dentro lo necesario para abrir el resto, y va cifrado con la misma clave que ellos. Cipher pide solo permiso de lectura para la carpeta original. Alguien que pueda escribir en la copia podría borrar ficheros o reponer una versión antigua de uno; «Comprobar que todo se abre» lo detecta, salvo que haya repuesto también un índice antiguo: entonces verías la copia entera tal como estaba ese día.

Una copia en la nube no sustituye a otra en casa: si pierdes la clave, o alguien vacía tu cuenta, te quedas sin ella.

## La página

- **Solo ejecuta sus propios bloques**, identificados por su huella SHA-256. Un texto o un nombre de fichero con código dentro se enseña tal cual. Además usa Trusted Types, que cierra la puerta por la que se cuela la mayoría de estos ataques.
- **Tiene prohibido conectarse a ningún sitio.** Lo dice su política de seguridad (CSP) y lo hace cumplir el navegador. Es una segunda barrera: una política así no impide que un código ajeno te lleve a otra página, y por eso la primera es que no pueda haberlo.
- **No guarda nada tuyo.** En el navegador solo quedan los ajustes, el acceso a las carpetas de tus copias y, si lo pides, tus buzones, cifrados. Las claves, nunca.
- **Se comprueba a sí misma** cada vez que se abre, con resultados calculados por la implementación en Python. Si algo no cuadra, no deja cifrar.
- **Borra la pantalla** si pasan diez minutos sin tocar nada, y vacía el portapapeles un minuto después de copiar una clave.

Un programa en JavaScript no puede garantizar que una clave desaparezca de la memoria. Cipher sobrescribe lo que puede; el resto se va al cerrar la pestaña.

**La web o el fichero.** Al usar la web confías en que GitHub sirva cada vez el mismo código. Con el fichero descargado usas siempre la misma copia, y la puedes comprobar.

## Comprobar que tu copia es buena

Cada versión publicada lleva un `SHA256SUMS.txt`:

```bash
sha256sum cipher.html              # Linux
shasum -a 256 cipher.html          # Mac
Get-FileHash cipher.html           # Windows, en PowerShell
```

También puedes construirla tú. `python3 build.py` no necesita instalar nada y da siempre los mismos bytes, así que la huella tiene que coincidir con la del fichero publicado.

## Avisar de un fallo

Si encuentras un problema de seguridad, abre un [aviso en GitHub](https://github.com/rkarillo-tech/cipher/issues/new) que diga solo eso, sin los detalles, para poder arreglarlo antes de que se conozca.

Nadie ajeno al proyecto ha auditado Cipher de forma profesional. Si te juegas mucho, tenlo en cuenta.
