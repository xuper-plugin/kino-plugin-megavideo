# MegaVideo: catálogo ligero (índice + un archivo por título)

Estado: **aprobado por el dueño el 2026-12-18**.

## Por qué

Usuarios con TV viejas reportan que la primera carga (bajar, descifrar, descomprimir y guardar) tarda muchísimo. Hoy una
instalación nueva baja unos 44 MB en 78 archivos, y solo la base son 107 MB descomprimidos. El 84 % son enlaces de
películas y capítulos que esa persona quizá nunca abra.

## Objetivos

1. Que una TV vieja haga el menor trabajo posible en la primera carga.
2. Que la portada se vea enseguida, y que sus títulos se puedan abrir antes de terminar el índice.
3. Que la búsqueda siga cubriendo todo el catálogo.
4. No hacer consultas innecesarias después de la primera carga.
5. Que quien ya tiene el catálogo lo conserve, sin empezar de cero.

**No son objetivos:** cambiar la app de Kino, cambiar el diseño de las pantallas, descargar videos.

**Sería un fracaso aunque funcione:** que abrir un título se sienta lento, que los enlaces queden públicos sin cifrar, o que una
actualización del plugin obligue a todos a bajar todo otra vez.

## Opciones consideradas

| Opción | A favor | En contra |
|---|---|---|
| Archivos dentro del repo del plugin | Era la idea inicial | Kino solo baja el manifiesto, `plugin.js` (máx. 1 MB) y el icono; la TV haría el mismo trabajo |
| Solo una base fresca más seguido | Nada que cambiar en el plugin | La TV sigue procesando 107 MB. Se hace ya, como alivio |
| Packs de 250 títulos | Pocos archivos | Hasta 2,8 MB descomprimidos para abrir un título; en un día normal cambian 120-140 de 164 |
| Packs con tope de 500 KB | Más parejos | En un día normal cambian 212 de 261 |
| **Un archivo por título (elegida)** | Mediana 0,5 KB, máximo 104 KB; solo cambia lo que cambió | Unos 40.000 archivos: no caben en un Release, van por raw |

El dueño eligió primero el índice con packs de 250 y pidió después hacerlo «de la forma más inteligente». El cambio a un
archivo por título es propuesta nuestra, por las medidas de arriba, y el dueño lo aprobó con este documento. **Si el hosting no
pasa las pruebas** (ver «Pruebas del hosting»), se usan los packs con tope de 500 KB: en el plugin cambia cómo se arma la
dirección y que hay que sacar el título del pack.

## Cómo queda

### Archivos publicados

En un repositorio de datos aparte, `xuper-plugin/megavideo-data`, servido por `raw.githubusercontent.com`:

- **`index-v3.json`**, sin cifrar, como los índices de hoy: `schema: 3`, `head`, `at`, `nextAt` (próxima publicación
  prevista, en UTC), `oldest`, `base` (id, seq y partes), `chunks`, `lists`, `home` y `hosts`.
- **Partes del índice**, cifradas, en el formato de importación actual: solo registros `t:` (y los `t:k` de las 12 series que los
  usan). Máximo 1,5 MB descomprimidos cada una. Primero lo verificado, después lo más nuevo. Sin `summary`.
- **Chunks del índice**, cifrados: los `t:` que cambiaron y los que se fueron, con `summary`, como hoy.
- **`lists`**, cifrado: las listas que hoy arma `saveLists` (`recentM`, `recentS`, `genres`, `buckets`, `cats`, `facets`,
  `gnames`, `titles`), ya calculadas para `base.seq`.
- **`t/<id % 100, dos cifras>/<id>.enc`**, uno por título: 12 bytes de iv, contenido cifrado y tag. Dentro, gzip de
  `{ v: 1, i, sv, upsert: [...] }` con el `t:` del título y sus `v:` / `e:` / `t:k`.

Las partes, los chunks y `lists` llevan el hash en el nombre. Los archivos de título tienen nombre fijo.

### La marca de versión `sv`

`sv` es el mayor `servers.seq` del título, **contando también los servidores muertos**: sin ellos, quitar el más reciente haría
bajar la marca y la TV no se enteraría. Va en su `t:` y en su archivo. Sigue **solo a los servidores**: el 16 de diciembre
cambiaron 15.904 títulos solo en sus datos (verificado, idiomas, géneros) y ninguno de sus archivos tenía que reescribirse.

`servers.seq` y `titles.seq` salen del mismo contador que el `head` y el `seq` de los índices, así que se pueden comparar con el
`seq` que ya guarda cada dispositivo.

El plugin guarda la versión que tiene de cada título dentro de su primer bloque (`v:<id>:0` o `e:<id>:0`).

### Quién hace cada parte

- **Servidor:** la sesión `Linux`, en `~/catalog-sources/db/publish.mjs` de famili (Node 22). Ya usa una copia de `records.js` de
  este repo. El cálculo de las listas se separa en una función pura en `src/catalog/lists.js`, y el servidor usa esa misma copia:
  no se escribe dos veces.
- **Plugin:** este repo.
- `scripts/gen-home.mjs` corre en el servidor cada 3 horas y usa `sync.js`. Tiene que leer el formato nuevo antes de actualizar
  el plugin allá, o la portada dejaría de generarse.
- El repo `megavideo-data` es público, como el del plugin, y se crea con la cuenta `xuper-plugin` solo tras la aprobación.

### Reglas del servidor

- Reescribir el archivo de un título solo si cambió su `sv`; si no, se reutiliza el mismo archivo cifrado.
- Un título que se va (sin servidores, o unido a otro) sale en el `remove` de un chunk del índice. Su archivo se conserva al menos
  30 días, por las TV que todavía tengan un índice anterior.
- Un iv aleatorio nuevo en cada escritura. Nunca se repite con la misma clave.
- Orden de subida: títulos, partes, chunks y listas primero; `index-v3.json` al final.
- Cada publicación es un commit con el anterior como padre (unos 3 MB en un día normal). Con un commit huérfano se enviaría todo
  cada día (unos 32 MB). Al pasar de unos 100 MB de historial, se aplasta con un solo commit huérfano.
- `index.json` e `index-v2.json` se siguen publicando igual para los plugins que no se actualicen.
- `data-branch-push.sh` y la portada de cada 3 horas no cambian.

### Primera carga

1. `index-v3.json`.
2. La portada que ya existe (`home-screen.json.gz`, 54 KB). Sus títulos se pueden abrir desde este momento.
3. `lists`, guardado directamente.
4. Las partes del índice, una por una. Con `kino.catalog.importFile` (Kino 0.9.97 o posterior) lo hace la app; en los
   anteriores, el plugin descifra y guarda los registros ya armados en grupos de 500.
5. Al terminar la última parte, se activa la búsqueda.

Si se corta, sigue en la parte donde iba.

### Al entrar a un título

1. `prepare(ref)`, que Kino llama cuando la persona se queda un momento en la página, baja el archivo si hace falta.
2. `resolve` hace la misma comprobación, por si `prepare` no corrió. Las dos usan la misma función.
3. Hace falta bajarlo si faltan sus bloques o si el `sv` del índice es mayor que el guardado.
4. Al guardar, los bloques del título se escriben en una sola operación y se borran los que sobren. El `t:` del archivo se
   escribe solo si no hay uno local o si el archivo es más nuevo.
5. Se usa siempre el camino de JavaScript, no `importFile`: admite una sola importación a la vez y chocaría con la del índice.
6. Se comprueba que el tag sea válido y que el `i` de dentro sea el título pedido.

Si raw entrega una copia vieja (su caché dura unos 5 minutos), se usa, pero no se marca como al día, y se vuelve a pedir
pasados 10 minutos.

### Si algo falla

- **La descarga falla y hay enlaces guardados:** se usan los guardados.
- **La descarga falla y no hay nada:** error claro de «no disponible, intenta de nuevo». No se oculta el título.
- **Ningún enlace funciona:** se pide de nuevo el archivo de ese título, sin pasar por el índice, como máximo una vez cada 10
  minutos por título. Si trae una versión nueva y queda tiempo (Kino da 20 s), se reintenta una vez. Reemplaza la lectura
  forzada del índice que hoy hace `noCopy`.

- **No se puede leer `index-v3.json`:** se prueba su copia en el Release `catalog` (el índice, sus partes, chunks y `lists` son pocos
  archivos y se suben también ahí). Si tampoco, queda la portada y se reintenta después. El plugin nuevo **nunca** vuelve a los
  formatos 1 o 2: pondría a una TV vieja a procesar los 107 MB. Por eso ese código se quita del plugin.

### Actualizaciones

- El índice se consulta cuando ya pasó `nextAt`. Como muchas TV tienen mal la hora, la espera se calcula contra la cabecera
  `Date` de la respuesta y se limita a entre 1 y 24 horas. Sin esa cabecera, 12 horas.
- Si `head` no cambió, no se baja nada más. Si cambió, solo los chunks que faltan (90-140 KB en un día normal).
- Si al dispositivo le faltan cambios que ya no están publicados, instala de nuevo el índice (unos 4 MB). Los enlaces ya guardados
  se conservan y `sv` dice cuáles siguen al día.
- No se baja nada por adelantado, ni siquiera lo de «Seguir viendo». Los capítulos nuevos aparecen porque su lista va en el `t:`.

### Quien ya tiene el catálogo completo

- Su catálogo no se borra y la app no se bloquea. El índice nuevo se importa por encima, en segundo plano.
- Los bloques guardados antes no tienen `sv`: cuentan como del `seq` que tenía el dispositivo al migrar.
- Los títulos que ya no están en el índice nuevo se quitan: son los de sus listas `recentM` y `recentS` que no aparezcan en las
  nuevas.
- Si la migración se corta, sigue donde iba, y mientras tanto todo funciona con lo anterior.

## Cómo sabremos que quedó mejor

Se mide en la TV vieja del dueño, **antes de programar** y al final, con la misma red:

1. Tiempo hasta ver la portada.
2. Tiempo hasta poder reproducir un título de la portada.
3. Tiempo hasta poder buscar.
4. Tiempo de cada paso: bajar, descifrar, descomprimir y guardar.
5. Tiempo entre pulsar un título nunca abierto y que empiece el video.

**Meta propuesta:** que el punto 3 sea al menos 5 veces más rápido y que el punto 5 no empeore más de 1 segundo.

Si la medición inicial muestra que lo lento es otra cosa, se revisa este diseño antes de programar.

La comparación se hace contra la carga con la base 5 recién publicada (unos 18 MB), no contra los 44 MB de antes: es lo que
un usuario nuevo tiene hoy. Se anota también la versión de Kino de la TV, porque decide si el trabajo lo hace la app o el plugin.

## Pruebas del hosting

Pasa si, desde la red de la TV:

- 200 títulos pedidos uno tras otro llegan sin ningún rechazo, y el 95 % en menos de 1 segundo;
- una publicación nueva se ve en raw en menos de 15 minutos;
- el repositorio acepta los 40.000 archivos y las publicaciones de 7 días seguidos sin avisos de GitHub.

Además, **el plugin no se publica sin un segundo sitio probado** para los archivos de título, que se usa cuando raw falla. Si raw
pasa pero no hay un segundo sitio que sirva, se le consulta al dueño antes de publicar.

## Orden de trabajo

1. Medir la carga actual en la TV vieja.
2. Probar el hosting: repo de datos, velocidad de raw desde la TV y qué pasa con muchas peticiones seguidas. Buscar y probar un
   segundo sitio de respaldo.
3. Servidor: publicar el formato nuevo junto a los actuales. Nadie lo usa todavía.
4. Plugin: primera carga, apertura de títulos, actualizaciones y migración, con sus pruebas.
5. Medir en la TV vieja y probar la migración con una copia de una instalación real.
6. Publicar el plugin firmado.

## Riesgos

1. **El paso lento está supuesto, no medido.** Lo resuelve el paso 1.
2. **raw falla o limita las peticiones.** Un título nunca abierto no se podría ver. Lo resuelve el paso 2.
3. **La migración deja títulos mezclados.** Se prueba con una copia real antes de publicar.

Confirmado en el código del servidor: `servers.seq` sube cuando un servidor aparece, cambia, muere, revive o pasa a otro título
por una unión, y nunca se borra una fila ya publicada. La velocidad medida (`kbps`) no lo sube, así que puede quedar algo vieja,
igual que hoy.

## Queda para después

- Actualizar en segundo plano con un `job` (Kino lo permite desde 0.9.95).
- Limpiar títulos que hace mucho no se abren: con medio KB por título no hace falta.
- Dejar de publicar los formatos 1 y 2, cuando casi nadie use un plugin anterior.

## A criterio de quien lo construya

Los nombres internos, cómo se divide el código entre archivos, el número exacto de títulos por parte (respetando el tope) y los
textos de error, siguiendo los que ya usa el plugin.
