# El formato de Cipher

Todo lo que hace falta para escribir otro programa que abra lo mismo. Hay dos implementaciones independientes de este documento: `src/engine.js` (JavaScript) y `cipher.py` (Python). `tests/test_cruzado.py` comprueba que cada una abre lo que escribe la otra.

Cipher escribe el formato **v3** y abre **v1**, **v2** y **v3**.

- [Idea general](#idea-general)
- [El fichero v3](#el-fichero-v3)
- [Cerraduras](#cerraduras)
- [Contenido](#contenido)
- [Cómo abrirlo, paso a paso](#cómo-abrirlo-paso-a-paso)
- [Mensajes, enlaces, sobres y buzones](#mensajes-enlaces-sobres-y-buzones)
- [Copias de una carpeta](#copias-de-una-carpeta)
- [Formatos anteriores](#formatos-anteriores)

## Idea general

Cada fichero tiene una **clave interna** de 256 bits al azar, que es la que cifra el contenido. Lo que escribe la persona no cifra el contenido: abre una **cerradura** que guarda esa clave interna. Un fichero puede tener varias cerraduras (la clave, un código de recuperación, un buzón), y se pueden cambiar sin volver a cifrar el contenido.

```
preámbulo · cerraduras · firma │ bloque 0 │ bloque 1 │ … │ último bloque
└──────────── cabecera ────────┘ └──────────── contenido ──────────────┘
```

Convenciones: los enteros van en *little-endian* salvo que se diga otra cosa; `‖` es concatenar; los tamaños, en bytes. `HKDF(ikm, sal, info, n)` es HKDF-SHA-256. La cadena `info` es siempre `"CIPHER-v3/" ‖ etiqueta ‖ 0x00 ‖ bytes extra`.

## El fichero v3

### Cabecera

| Posición | Tamaño | Campo | |
| ---: | ---: | --- | --- |
| 0 | 4 | marca | `42 43 50 48`, «BCPH» |
| 4 | 1 | versión | `3` |
| 5 | 1 | conjunto | `1` o `2` (abajo) |
| 6 | 1 | tamaño de bloque | exponente de 2, de 16 a 24. Cipher escribe `20`: 1 MiB |
| 7 | 1 | reservado | `0` |
| 8 | 16 | identificador | al azar. Es público y de él sale el sello |
| 24 | 2 | tamaño del área de cerraduras | |
| 26 | 1 | cuántas cerraduras | al menos una |
| 27 | … | cerraduras | cada una: tipo (1), tamaño (2) y cuerpo |
| … | 32 | firma | HMAC-SHA-256 de todo lo anterior |

Los primeros 24 bytes son el **preámbulo**. No cambian nunca y van como datos asociados (AAD) en todo lo que se cifra, así que ningún bloque sirve en otro fichero ni con otro conjunto.

La firma usa la clave `HKDF(clave interna, identificador, "header", 32)`. Además de detectar cambios en la cabecera, ata el fichero a una sola clave interna: AES-GCM por sí solo no lo garantiza, y sin esto se podría fabricar un fichero que mostrase cosas distintas con dos claves distintas.

### Conjuntos de cifrado

| | Cifrado | Clave | Añade |
| ---: | --- | ---: | ---: |
| `1` | AES-256-GCM | 32 | 16 |
| `2` | AES-256-GCM y, sobre su resultado, ChaCha20-Poly1305 | 64 | 32 |

En el conjunto 2, los 32 primeros bytes de la clave son para AES y los otros 32 para ChaCha20. Los dos usan el mismo nonce y los mismos datos asociados. Para leer el contenido habría que romper los dos.

## Cerraduras

Un tipo que no se conozca se salta: puede ser de una versión posterior, y quizá otra cerradura sí sirva.

### Tipo 1: clave

| Tamaño | Campo | |
| ---: | --- | --- |
| 1 | marcas | bit 0: exige fichero llave. Bit 1: es un código de recuperación. El resto, 0 |
| 1 | derivación | `1` PBKDF2-HMAC-SHA-256, `2` Argon2id (versión 0x13) |
| 4 | p1 | Argon2id: memoria en KiB. PBKDF2: iteraciones |
| 4 | p2 | Argon2id: pasadas. PBKDF2: 0 |
| 1 | p3 | Argon2id: carriles. PBKDF2: 0 |
| 16 | sal de la derivación | se repite si varias cerraduras comparten derivación |
| 16 | sal de la cerradura | siempre distinta |
| 48 o 64 | clave interna, cifrada | según el conjunto |

```
base     = Argon2id(clave en bytes, sal de la derivación, p1, p2, p3, 32)
secreto  = base                           o   base ‖ SHA-256(fichero llave)
k        = HKDF(secreto, sal de la cerradura, "password" + conjunto + marcas, 32 o 64)
cifrada  = cifrar(k, nonce = 12 ceros, AAD = preámbulo, clave interna)
```

El nonce puede ser cero porque cada `k` se usa una sola vez.

**El fichero llave** puede ser cualquiera de entre 1 y 500 000 000 bytes. Es un límite para quien cifra. Hasta la 2.7.1, `cipher.py` admitía también los vacíos y los mayores, y por eso al abrir no los rechaza.

**De la clave escrita a bytes.** Si, quitando espacios, guiones (también el bajo y los largos) y puntos, y pasando `I` y `L` a `1` y `O` a `0`, es un código de recuperación válido, se usa su forma normal (mayúsculas, en grupos de cinco con guiones). Si no, el texto en UTF-8 normalizado a NFC, para que las tildes den los mismos bytes en Windows, Mac y móvil.

**Código de recuperación.** 24 símbolos al azar (120 bits) y uno de control, del alfabeto `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. El de control es Luhn en base 32: recorriendo los 24 de derecha a izquierda se duplica uno sí y uno no, empezando por el último; se suman cociente y resto entre 32 de cada uno, y el control es `(32 − suma mod 32) mod 32`.

**Parámetros que escribe Cipher:**

| | Conjunto | Memoria | Pasadas | Carriles |
| --- | ---: | ---: | ---: | ---: |
| Normal | 1 | 256 MiB | 3 | 1 |
| Nivel máximo | 2 | 512 MiB | 4 | 1 |
| Código de recuperación | el del fichero | 8 MiB | 1 | 1 |

El código de recuperación no necesita un paso caro: nadie puede probar 2¹²⁰ códigos. Y abre por sí solo: aunque la clave exija un fichero llave, el código no.

Son los valores de partida. Si al cifrar falta memoria, la aplicación la baja a la mitad las veces que haga falta, hasta 64 MiB, y lo dice. Las pasadas y el conjunto no cambian. `cipher.py` no la baja: da un error. Al abrir valen siempre los que estén escritos en la cabecera.

**Límites al leer.** Fuera de ellos se rechaza el fichero, para que uno malicioso no pueda agotar el equipo: Argon2id, de 8 MiB a 2 GiB, de 1 a 20 pasadas, de 1 a 16 carriles y memoria × pasadas de 16 GiB como mucho; PBKDF2, de 100 000 a 10 millones de iteraciones. Esos dos máximos valen también para la suma de todas las derivaciones distintas de una cabecera: si no, con 255 cerraduras dentro de los límites se podría tener un equipo calculando una hora.

### Tipo 2: buzón

| Tamaño | Campo | |
| ---: | --- | --- |
| 1 | mecanismo | `1`: X-Wing (X25519 y ML-KEM-768) |
| 1120 | encapsulado | |
| 48 o 64 | clave interna, cifrada | |

```
encapsulado, secreto = X-Wing.Encaps(clave pública del buzón)
k                    = HKDF(secreto, identificador, "mailbox" + conjunto, 32 o 64)
```

X-Wing es el de [draft-connolly-cfrg-xwing-kem](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/). La clave privada es su semilla de 32 bytes. Si el encapsulado no es válido, esa cerradura no se abre, igual que si fuera de otro buzón.

## Contenido

Se cifra una sola tira de bytes:

```
tamaño del índice (4) ‖ índice ‖ contenido 1 ‖ contenido 2 ‖ … ‖ relleno de ceros
```

**El índice** es JSON en UTF-8, de 32 MiB como mucho:

```json
{"c": 1798667640000, "e": [
  {"k": "note", "s": 38},
  {"n": "Fotos/faro.jpg", "s": 51300, "t": "image/jpeg", "m": 1798667280000}
]}
```

`c` es cuándo se cifró, en milisegundos desde 1970. En cada entrada, `s` es el tamaño, `n` la ruta con `/`, `t` el tipo y `m` la fecha de modificación. Las entradas con `k` no son ficheros: `note` es un texto en UTF-8, `mailbox` es la llave de un buzón y `backup`, el índice de una [copia de carpeta](#copias-de-una-carpeta). `c`, `t` y `m` pueden faltar.

Al leerlo, para que todos los programas acepten lo mismo:

- Es un objeto, y `e`, una lista. No lleva marca de orden de bytes ni valores que no sean JSON, como `NaN`.
- `s` es un entero de 0 a 2⁵³ − 1. `k`, si está, es un texto, y uno vacío es como si no estuviera. `n` es un texto, y solo puede faltar cuando hay `k`. Si algo de esto no se cumple, el fichero está dañado.
- `c` y `m` que no sean números de ±8,64 × 10¹⁵ como mucho valen 0, y una `t` que no sea un texto, nada. Los decimales se quitan.
- Medio par sustituto suelto en `n` se cambia por U+FFFD.
- Un programa puede rechazar un índice con más de cien niveles anidados. Cipher no escribe más de tres.

**El relleno** lleva la tira a un tamaño redondo, para que no delate el original. Es [Padmé](https://petsymposium.org/popets/2019/popets-2019-0056.php), con un mínimo de 128 bytes: si `E = ⌊log₂ n⌋` y `S = ⌊log₂ E⌋ + 1`, se redondea hacia arriba al siguiente múltiplo de `2^(E−S)`. Crece un 12 % como mucho, y en ficheros grandes menos de un 3 %.

**Los bloques.** La tira se corta en trozos del tamaño indicado en la cabecera (el último puede ser más corto) y cada uno se cifra con:

```
k      = HKDF(clave interna, identificador, "payload" + conjunto, 32 o 64)
nonce  = número de bloque, desde 0 (11 bytes, big-endian) ‖ 1 si es el último, 0 si no
AAD    = preámbulo
```

Con el número y la marca de último, un bloque cambiado de sitio, repetido, quitado o añadido no se puede abrir.

## Cómo abrirlo, paso a paso

1. Leer la cabecera (64 KiB y pico como mucho) y comprobar marca, versión y límites.
2. Con la clave, calcular cada derivación distinta y probar las cerraduras que la usan. Si ninguna se abre, la clave no es correcta.
3. Con la clave interna, comprobar la firma de la cabecera.
4. Descifrar **primero el último bloque**: si es auténtico y lleva la marca, el fichero está entero.
5. Leer el índice, comprobar que los tamaños cuadran con el total, relleno incluido.
6. Descifrar lo que se pida. No se entrega ningún bloque que no sea auténtico.

Abrirlo comprueba la cabecera, el final y el índice. Sacar un fichero comprueba, además, los bloques que ocupa. Para saber que todo está bien hay que recorrerlos todos, relleno incluido: es lo que hace Cipher al terminar de cifrar, y `cipher.py verify`.

Los nombres del índice vienen de fuera: antes de usarlos como rutas hay que quitar `..`, barras iniciales y caracteres de control.

**Cambiar las cerraduras** es escribir otra cabecera con el mismo preámbulo y la misma clave interna, y dejar los bloques como están.

## Mensajes, enlaces, sobres y buzones

**Mensaje.** El fichero en Base64, en líneas de 64 caracteres, entre `-----BEGIN CIPHER MESSAGE-----` y `-----END CIPHER MESSAGE-----`. Al leerlo se ignoran los espacios y las marcas `>` de los correos.

**Enlace.** `https://cipher-cifrado.github.io/cipher/#m=` y el fichero en Base64 para URL, sin relleno. Lo que va detrás de `#` no se manda al servidor.

**Sobre.** Un HTML con el motor de Cipher y el fichero en Base64 dentro de `<script type="text/plain" id="contenido">`.

**Enlace de un buzón.** `#para=` y, en Base64 para URL: `01 01 ‖ clave pública X-Wing (1216) ‖ nombre en UTF-8`, con 200 bytes como mucho para el nombre. Su identificador son los 16 primeros bytes del SHA-256 de la clave pública. De él sale el dibujo del sello, y sus 8 primeros bytes son las 16 cifras que se comparan con el dueño. El nombre no cuenta: cualquiera puede poner el que quiera.

**Fichero de un buzón.** Un fichero v3 normal, con una entrada `mailbox`: semilla (32) ‖ nombre en UTF-8.

## Copias de una carpeta

Una copia es una carpeta con un fichero v3 normal por cada fichero original, y otro llamado `indice.enc`. No añade nada al formato.

- Cada `.enc` lleva una sola entrada, cuyo nombre es la ruta que tenía en la carpeta original al cifrarlo. Por eso se puede recuperar todo sin el índice.
- Todos comparten la derivación de la clave (misma sal), así que se abren con un solo cálculo. La clave interna, el identificador y la sal de la cerradura sí son distintos en cada uno.
- Con los nombres ocultos, cada `.enc` se llama con 16 símbolos al azar. Si no, con la ruta original y `.enc` detrás, salvo que ya hubiera otro igual o no cupiera en el disco.
- Puede haber varios `.enc` con el mismo nombre dentro. El bueno es el que tenga la `c` más alta en su índice, es decir, el que se cifró más tarde. Los demás son versiones anteriores. Con los nombres a la vista, están en la carpeta `Versiones anteriores`.

`indice.enc` lleva una entrada `backup`, que es JSON:

```json
{"v": 1, "id": "…", "name": "Fotos", "hidden": true, "updated": 1798667640000,
 "locks": [{"kdf": {"id": 2, "p1": 262144, "p2": 3, "p3": 1, "salt": "…"}, "master": "…", "recovery": false}],
 "files": [["Viaje/faro.jpg", "7txt15pgz7e51sp1.enc", 51300, 1798667280000]],
 "old": [["Viaje/faro.jpg", "k3v9q0m2x7r5t1wz.enc", 48200, 1798580880000, 1798667640000]]}
```

`id` es un identificador al azar del que sale el sello de la copia. `locks` guarda la `base` de cada cerradura, para poder añadir ficheros que se abran también con el código de recuperación cuando solo se ha escrito la clave. En `files` van la ruta, el `.enc`, el tamaño y la fecha: si los dos últimos no han cambiado, el fichero no se vuelve a cifrar. Al abrir un fichero se comprueba que el nombre, el tamaño y la fecha que lleva dentro son los del índice, para detectar si se ha cambiado por otro o por una versión antigua.

Pueden aparecer además:

- Un quinto valor en una entrada de `files`: otra fecha con la que ya se ha comprobado que el contenido es el mismo. Pasa al recuperar los ficheros o al llevarlos a otro ordenador.
- Un sexto valor: la ruta que lleva dentro el `.enc`, si es distinta de la primera. Pasa cuando un fichero cambia de sitio o de nombre en la carpeta original: no se vuelve a cifrar, solo se apunta su ruta nueva. El quinto valor es entonces 0 si no hay otra fecha.
- `old`: las versiones anteriores. El quinto valor es cuándo dejaron de ser la última. El sexto, igual que en `files`.
- `before`: con la misma forma que `locks`, las cerraduras de antes, mientras se está cambiando la clave. El índice es lo primero que se escribe con la nueva, así que si el cambio se corta, con ella se abre todo: lo que ya se ha cambiado y lo que no.

- `unread`: las rutas que no se pudieron leer la última vez. `more`: cuántas más había, si pasan de mil. `full`: cuándo se copió todo por última vez. `lapsed`: pares de ruta y fecha de los que se perdió la última versión y queda una anterior. Solo sirven para avisar.
- `made`: pares de ruta y momento en que se cifró, para los `.enc` que han podido usar un nombre ya usado. Distingue dos versiones con el mismo nombre, tamaño y fecha.
- `late`: en lo que se guarda en un móvil, las rutas que son de una versión anterior, porque la última no se pudo descargar.

Al lado puede haber un `indice anterior.enc`, con la misma forma: es el índice de la vez anterior, por si el otro se pierde. Antes de la 2.7.1 podía llamarse así el `.enc` de un fichero, con los nombres a la vista: si el índice lo tiene en su lista, es eso.

Si alguna entrada tiene sexto valor, `v` es 2. Si no, es 1, y las versiones de Cipher anteriores a la 2.5 también lo entienden.

Quien solo lea la copia puede no hacer caso de nada de esto. Con probar las cerraduras de `locks` y de `before` se abre todo, aunque los ficheros que hayan cambiado de sitio saldrán donde estaban antes.

## Formatos anteriores

Solo se leen. Todo lo que se cifra ahora sale en v3.

### v2 (Cipher 1.0)

| Posición | Tamaño | Campo |
| ---: | ---: | --- |
| 0 | 5 | `BCPH`, `2` |
| 5 | 1 | marcas: bit 0, exige fichero llave |
| 6 | 1 | derivación, como en v3 |
| 7 | 9 | p1 (4), p2 (4), p3 (1) |
| 16 | 1 | tamaño de bloque, de 12 a 24 |
| 17 | 16 | sal |
| 33 | 7 | prefijo del nonce |
| 40 | 32 | compromiso |

```
base        = derivación(UTF-8(NFC(clave)), sal)
s           = SHA-256(fichero llave) si lo exige; si no, la sal
compromiso  = HMAC-SHA-256(HKDF(base, s, "CIPHER-v2/commit", 32), bytes 0 a 39)
k           = HKDF(base, s, "CIPHER-v2/enc", 32)
nonce       = prefijo ‖ contador (4, big-endian) ‖ marca
```

Detrás: tamaño del índice cifrado (4), el índice (contador 0, marca 2) y los bloques (contador desde 1; marca 1 en el último y 0 en los demás). Todo en AES-256-GCM con los 72 bytes de la cabecera como AAD. El índice es JSON: `{"t":"text","s":…}` o `{"t":"file","n":nombre,"m":tipo,"d":fecha,"s":tamaño}`. Aquí las `info` de HKDF son las cadenas tal cual, sin nada detrás.

### v1

`BCPH ‖ 1 ‖ iteraciones (4) ‖ sal (16) ‖ IV (12) ‖ AES-256-GCM`, sin AAD, con la clave de PBKDF2-HMAC-SHA-256 sobre el texto sin normalizar. En los ficheros, el contenido empieza por el tamaño del nombre (2) y el nombre. Como va todo en un bloque, hay que tenerlo entero en memoria: la aplicación los abre de hasta 2 GiB.
