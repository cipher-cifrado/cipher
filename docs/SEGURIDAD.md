# Seguridad

De qué protege Cipher, de qué no, y por qué está hecho así.

## De qué protege

Alguien consigue lo que has cifrado: un disco perdido, una cuenta de correo robada, la nube de un tercero. Sin la clave:

- No puede leer el contenido, ni los nombres de los ficheros, ni cuántos hay, ni sus fechas.
- Del tamaño solo sabe una aproximación.
- No puede cambiar nada sin que se note al abrirlo.
- Para adivinar la clave tiene que gastar 256 MiB de memoria y un buen rato de cálculo **por cada intento**. Si se cifró en un dispositivo con poca memoria puede ser menos, nunca por debajo de 64 MiB: se ve en «Con qué está cifrado», al ir a abrirlo.

## De qué no protege

- **De una clave fácil.** Es lo que más importa, con diferencia. Con Argon2id, un millón de intentos por segundo exige una instalación enorme, pero «verano2026» cae a la primera. Una frase de seis palabras elegidas por Cipher son 65,7 bits: a ese ritmo, casi un millón de años.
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

**Copias de una carpeta.** Quien vea la copia sabe cómo se llama su carpeta, cuántos ficheros hay, su tamaño aproximado y cuáles cambian, pero no qué son. El nombre de la carpeta se puede elegir, para que no diga nada. El índice lleva dentro lo necesario para abrir el resto, y va cifrado con la misma clave que ellos. Cipher pide solo permiso de lectura para la carpeta original. El de escritura lo pide si eliminas un fichero que sigue en ella, para borrarlo, o si quieres que uno que falta vuelva a su sitio. Nunca cambia ni sustituye los que ya hay.

Si un virus estropea tus originales, la siguiente actualización no se lleva por delante la copia: los de antes siguen en ella hasta que pidas borrarlos. Si el virus llega también a la carpeta de la copia, solo te queda lo que guarde la nube en su papelera o en su historial.

**Qué se da por copiado.** Al actualizar se miran el tamaño y la fecha de cada fichero, no su contenido. Un programa que cambie un fichero sin tocar ninguno de los dos pasaría inadvertido: para eso está «Comparar con tu carpeta», que los lee enteros. «Comprobar que todo se abre» mira solo la copia, y detecta también lo que falta.

Al eliminar un fichero se vuelve a mirar justo antes de borrarlo, y si ha cambiado desde que se hizo la pregunta, o no es igual byte a byte que lo que hay en la copia, no se toca. Entre esa mirada y el borrado quedan unas milésimas que el navegador no deja cerrar.

Alguien que pueda escribir en la copia podría borrar ficheros, y Cipher avisa de los que falten. También podría reponer una versión antigua de uno, y lo detecta «Comprobar que todo se abre». Si repone además un índice antiguo, verías la copia tal como estaba ese día; Cipher lo nota si la última la hiciste desde ese mismo navegador, y no escribe nada en ella hasta que le digas qué hacer. También si pasa con la copia ya abierta. Lo mismo si falta el índice: lo más normal es que la nube no haya terminado de sincronizar. Al lado del índice se guarda el de la vez anterior, también cifrado. Se borra al cambiar la clave y al eliminar ficheros.

Dos ordenadores que actualicen a la vez la misma copia no se coordinan entre sí. No se pierde contenido, pero manda el último índice que se suba: es mejor hacerlo desde uno solo cada vez.

Al cambiar la clave de una copia, los ficheros reciben una cerradura nueva, pero su clave interna es la misma. Google Drive y otras nubes guardan un tiempo lo que había antes, y eso se abre con la clave antigua. Si crees que alguien la conoce, haz una copia nueva y borra la anterior.

«Cifrar automáticamente lo nuevo» mantiene la copia abierta, y con ella lo que sale de la clave, en la memoria del navegador. Al rato de no tocar nada se oculta lo que hay en ella, y para volver a verlo se pide la clave.

Las miniaturas y lo que se ve sin guardar se descifran en memoria. De cada fichero se comprueba antes que nadie lo ha tocado. Lo que miras se suelta al pasar a otro, y lo que guardas, al minuto. Se conservan solo las últimas 300 miniaturas (100 en el móvil), y se borran al cerrar la copia o al rato de no tocar nada. Cipher no escribe nada de esto en el disco, pero no controla lo que haga el navegador: con ficheros muy grandes puede usar su carpeta temporal, y el sistema puede pasar memoria al disco. Si te preocupa que alguien se lleve el ordenador, cifra también el disco (BitLocker, FileVault).

En el móvil, y en los navegadores que no dejan escribir bien en una carpeta, la copia solo se lee: Cipher pide permiso de lectura y nada más. Con «Guardar en este dispositivo», los `.enc` se quedan tal como están, cifrados, en el almacenamiento que el navegador reserva a esta web. Ninguna otra puede leerlo. Al lado va una ficha sin cifrar con el nombre de la copia, cuántos ficheros son, lo que ocupan y su fecha: quien use el móvil desbloqueado puede ver que existe, pero no lo que hay. Con el fichero descargado no se ofrece, porque ahí el almacenamiento es común a todas las páginas del disco.

Una copia en la nube no sustituye a otra en casa: si pierdes la clave, o alguien vacía tu cuenta, te quedas sin ella.

## La página

- **Solo ejecuta sus propios bloques**, identificados por su huella SHA-256. Un texto o un nombre de fichero con código dentro se enseña tal cual. Además usa Trusted Types, que cierra la puerta por la que se cuela la mayoría de estos ataques.
- **Tiene prohibido conectarse a ningún sitio.** Lo dice su política de seguridad (CSP) y lo hace cumplir el navegador. Es una segunda barrera: una política así no impide que un código ajeno te lleve a otra página, y por eso la primera es que no pueda haberlo.
- **No guarda nada tuyo sin cifrar.** En el navegador solo quedan los ajustes, el acceso a las carpetas de tus copias y, si lo pides, tus buzones y las copias que guardes en el dispositivo, cifrados. Las claves, nunca.
- **Se comprueba a sí misma** cada vez que se abre, con resultados calculados por la implementación en Python. Si algo no cuadra, no deja cifrar.
- **Borra la pantalla** si pasan diez minutos sin tocar nada.
- **Vacía el portapapeles** un minuto después de copiar una clave, si la página sigue delante. Los navegadores no dejan hacerlo desde el fondo, y Firefox y Safari, nunca; en esos casos, avisa.

Un programa en JavaScript no puede garantizar que una clave desaparezca de la memoria. Cipher sobrescribe lo que puede; el resto se va al cerrar la pestaña.

### La web o el fichero

Al usar la web confías en que GitHub sirva cada vez el mismo código. Con el fichero descargado usas siempre la misma copia, y la puedes comprobar.

A cambio, en un navegador todas las páginas abiertas desde el disco comparten el almacenamiento y los permisos. Si Cipher recordase ahí el acceso a tus carpetas, otra página guardada en tu ordenador, como el adjunto de un correo, podría leerlas mientras lo tienes abierto. Por eso el fichero descargado no recuerda las copias. (La versión 2.1.0 sí lo hacía. La 2.2.0 borra lo que hubiera guardado.)

En la web, el almacenamiento y los permisos son comunes a todas las páginas de una misma dirección. Por eso Cipher tiene la suya, `cipher-cifrado.github.io`, y en ella no se publica nada más. (Hasta la 2.5.0 compartía dirección con otras páginas.)

## Comprobar que tu copia es buena

Cada versión publicada lleva un `SHA256SUMS.txt`:

```bash
sha256sum cipher.html              # Linux
shasum -a 256 cipher.html          # Mac
Get-FileHash cipher.html           # Windows, en PowerShell
```

También puedes construirla tú. `python3 build.py` no necesita instalar nada y da siempre los mismos bytes, así que la huella tiene que coincidir con la del fichero publicado.

## Avisar de un fallo

En [SECURITY.md](../SECURITY.md) está cómo hacerlo en privado.

Nadie ajeno al proyecto ha auditado Cipher de forma profesional. En enero de 2027 se revisaron la 2.6.1 y la 2.7.0 con otra herramienta de inteligencia artificial, y de ahí salieron los arreglos de la 2.7.0 y la 2.7.1. Esas revisiones no evaluaron el cifrado. Si te juegas mucho, tenlo en cuenta.
