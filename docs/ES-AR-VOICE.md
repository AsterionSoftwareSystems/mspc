# Guía de voz — español rioplatense (`es-AR`)

Para que la voz sobreviva al que la escribió. Si tenés que tocar una cadena de
`src/renderer/src/i18n/locales/es-AR.json`, seguí esto y el resultado va a sonar
igual que el resto.

## La regla que decide los empates

**Cuando elegante y natural tiran para lados distintos, gana natural.** `te
necesita` le gana a *requiere su atención*; `se fue` le gana a *ausente*; `libre`
le gana a *inactivo*. Las tres son más cortas **y** más humanas a la vez — cuando
las dos cosas coinciden, acertaste.

## Voseo, siempre

`tocá`, `mandale`, `apretá`, `escribí`, `elegí`, `agregá`, `dejalo`, `pasaste`,
`podés`, `querés`, `tenés`, `seguís`. Nunca *tú/tienes/pulsa*, nunca
*ordenador/vale/fichero*.

## Tipografía: se conserva, no se traduce

La UI escribe sus botones y badges **en minúscula por diseño**. `save` → `guardar`,
`idle` → `libre`, en minúscula. Lo que **grita en el original sigue gritando**:
`BOSS` → `JEFE`, los títulos de paso en mayúsculas.

## Mirá quién pinta la cadena antes de elegir la palabra

`common.on`/`off` se tradujeron primero como `sí`/`no`, que es lo correcto para
una **etiqueta de elección**. Pero los 20 sitios de llamada son
`{estado ? t('common.on') : t('common.off')}`: el botón **muestra el estado**, no
ofrece una opción. Por eso dicen **`activado`/`desactivado`**.

**La ambigüedad de una etiqueta no se resuelve eligiendo mejor la palabra: se
resuelve mirando quién la pinta.**

## Cuando el texto tiene que COINCIDIR con algo de afuera, gana la fidelidad

**No es una excepción: es una regla, y apareció dos veces.**

1. **Etiquetas de ajustes del sistema operativo** — «Prevent automatic sleeping
   when the display is off», «Configuración → Sistema → Energía y batería».
2. **Campos y conceptos de productos ajenos** — «Signing secret», «Bot token»,
   «Request URL», «Event Subscriptions», `message.channels`, el header
   `x-md-webhook-secret`.

El caso que lo cierra: **Slack no traduce «Signing Secret» en su propia
pantalla.** Si nosotros lo traducimos, mandamos a alguien a buscar un campo que no
existe. Lo mismo con una casilla de macOS, o con un endpoint de nuestra propia
API que el que llama tiene que escribir tal cual.

**La prosa alrededor sí se traduce** — eso es lo que vuelve la regla usable en vez
de una rendición. Se traduce todo menos la cadena exacta que el usuario tiene que
reconocer o tipear.

## Etiqueta abstracta + descripción concreta

Cuando un gesto es del producto y no del idioma, no fuerces una sola palabra que
cargue todo. `steer` es **`orientar`** en la etiqueta y **«mandale una nota»** en
la descripción. (`guiar` sugiere llevar desde el principio, y esto interrumpe a
mitad de camino; `encarrilar` implica que se había descarrilado, un juicio que la
UI no hace.)

## Una acción, una palabra, en todas las pantallas

El disyuntor **orienta → acota → frena**; el control de agente dice «frenar
después de este paso»; el botón de Slack dice «frenar». Es a propósito: **si tres
pantallas distintas frenan cosas, tienen que frenarlas con la misma palabra.**
Por eso `stop` es `frenar` y no *parar* ni *detener*, y `steer` es `orientar`
tanto en el botón como en la descripción del disyuntor.

Esta es la coherencia que se pierde traduciendo clave por clave, y la razón por la
que conviene que la voz la lleve una sola mano — o, ahora, esta guía.

## Glosario

| en | es-AR | |
|---|---|---|
| agent | agente | |
| idle | libre | no *inactivo* |
| needs you | te necesita | |
| steer | orientar | la descripción dice «mandale una nota» |
| boss | jefe (`JEFE` en el badge) | |
| spend cap | tope de gasto | |
| floor | piso | |
| hive | colmena | |
| harness home | casa del harness | |
| guardrails | barandas | |
| trigger | disparador | |
| circuit breaker | disyuntor | |
| plain language | en criollo | en las variantes `*Plain`, para público no técnico |
| spawn | abrir | «abrí un agente»; `respawn` → reabrir |
| hire | fichaje | el verbo en las variantes `*Plain` sigue siendo *contratar* |
| dispatch | encargar | el botón, y «su casilla de encargos» donde se lo nombra |
| board (`board.md`) | pizarrón | el kanban de tareas es el *tablero* |
| briefing | consigna | |
| worker | trabajador | |
| god (etiqueta junto al nombre) | (jefe) | igual que el badge `JEFE` |
| Talk | Hablar | nombre de la función de voz, con mayúscula |
| Prerequisites | Requisitos | la página de Ajustes; los punteros «→ Requisitos» la nombran así |
| detached HEAD | HEAD desacoplado | los estados de git, como los dice git en español: *sin seguimiento*, *sin fusionar*, *árbol de trabajo limpio* |

## Lo que NO se traduce

- **Nombres propios y de producto:** Munder Difflin, Michael Scott Paper Company,
  LimeZu, *Modern Interiors*, Slack, MemPalace, y los nombres de motores (Claude
  Code, Codex, Kimi, Cursor, Qwen, Antigravity…).
- **Identificadores técnicos:** `/skill`, `/compact`, `fleet.json`, `PROTOCOL.md`,
  `TELEMETRY.md`, rutas, flags (`bypassPermissions`, `codex -a untrusted`), IDE,
  PTY, git, SVG, USD, Esc.
- **Las etiquetas de ajustes del SO que van entre comillas.** Un macOS en español
  no llama a esa casilla como la llamaría una traducción nuestra, y mandar a
  alguien a buscar una etiqueta que no existe es peor que mostrarle la inglesa que
  sí va a leer. La prosa alrededor sí se traduce.
- **Las interpolaciones**, exactas: `{{godName}}`, `{{count}}`, `{{name}}`… Una
  llave rota **no da error: imprime el literal en pantalla**.

## Si el inglés está mal, no lo arregles acá

Traducilo fiel y reportalo. La tarjeta de features dice «ELEVEN ENGINES» y la
tabla tiene trece: en español dice «ONCE MOTORES». **Una divergencia inventada en
un solo locale es la deriva que el guard de paridad no puede ver** — compara
rutas, no significados. El número se corrige en el origen, para los cuatro
locales a la vez.

## El guard

`test/locale-parity.test.cjs` exige el **mismo árbol de claves que `en`, por ruta
completa**, sin cadenas vacías (una cadena vacía **no** cae al inglés: renderiza
nada) y con todas las interpolaciones intactas. **Tiene que estar VERDE siempre**,
también a mitad de una traducción: `es-AR` arrancó como copia de `en`, así que el
árbol coincide desde el primer commit. **Un rojo es un fallo de verdad** — una
clave que falta o sobra, una cadena vacía, una llave rota —, nunca «falta traducir».

**La barra de progreso real es otra cosa, y se lee como informe, no como test:**
cuántas cadenas de `es-AR` siguen idénticas a `en`. (Un test rojo durante toda una
traducción enseñaría a ignorar el rojo.) Al cerrar t-445 quedan 52, todas a
propósito: identificadores, nombres de producto, etiquetas ajenas, cadenas que son
sólo interpolación y palabras que se escriben igual (Color, General, monitor…).

```
node -e 'const e=require("./src/renderer/src/i18n/locales/en.json"),s=require("./src/renderer/src/i18n/locales/es-AR.json");(function w(a,b,p){for(const k in a){const q=p?p+"."+k:k;typeof a[k]=="object"?w(a[k],b[k],q):b[k]===a[k]&&console.log(q)}})(e,s,"")'
```
