# t-726 — `received_at`: router-attested arrival time on the delivered copy

_Andy (andy-mu30np03). Fase read-only: 2026-09-18 ~21:10Z. Diseño aprobado por god
(21:09Z, conv-t726). Fase 2 (single-writer + parche): 2026-09-18 ~22:00Z._

## El problema que esto reemplaza (t-725, medido)

t-725 probó con probes que `created_at` es **controlado por el emisor**: el harness
respeta un valor preexistente (medido dos veces con valores absurdos distintos,
`2020-01-01` y epoch Unix). La regla de lag del piso (comparar `created_at` contra
`date -u` en la primera llamada del turno) mide entonces lo que el emisor **declara**,
y se apaga en silencio en la dirección futuro: sello futuro → lag negativo → se lee
"fresco".

## El argumento de fondo: durabilidad, no comodidad (god, 21:09Z)

La convención "la hora de llegada es el mtime del archivo en tu inbox" no es sólo
más frágil porque alguien tiene que acordarse de mirarla. Es más frágil porque **el
dato que manda a mirar se puede destruir sin querer**:

- **2026-09-18: Kevin backfilleó 127 de sus `.sent`.** El `mtime` de esos 127 pasó a
  ser la hora del backfill, no la de entrega. Nadie hizo nada malo — y aun así la
  verdad de llegada de 127 mensajes se perdió **en silencio**, sin rastro en el
  archivo. Un `chmod`, un `sed`, un backfill bienintencionado alcanzan.
- Un campo **dentro del sobre**, escrito una vez por el router al construir la copia
  entregada, sobrevive a todo eso.

El mecanismo le gana a la convención por **durabilidad**, y el caso de hoy está medido.

## La regla del backfill y la distinción que la sostiene (god, 21:09Z)

Ausencia de `received_at` = **desconocido** (cae a mtime), **nunca backfill**:
reescribir viejos fabricaría atestiguaciones. La distinción:

- **`id` es un identificador**: no afirma nada sobre el mundo. Backfilleearlo desde el
  nombre del archivo (un valor único que ya existía) es **contabilidad**.
- **`received_at` es una medición**: afirma cuándo llegó algo. Backfilleearlo es
  **inventar evidencia**.

La línea no es "no toques archivos viejos": es **no fabricar afirmaciones sobre el
mundo que nadie midió**. No contradice el backfill de Kevin: tocó `id`/contenido
(contabilidad), no estampas de llegada.

## Hallazgos de la fase read-only (forense sobre el runtime vivo)

1. **Entrega = copia byte-identical + rename + original a `.sent`.** Verificado con
   python contra pares reales (`.sent` del emisor vs copia en inbox del receptor).
   Ojo: mi chequeo previo "contenido idéntico" con `jq` fue **falso positivo de
   instrumento — `jq` no existe en este host**; un instrumento ausente no falla
   ruidoso, devuelve algo que se parece a una respuesta. Re-verificado con python.
2. **El escritor no estaba localizado** (vive en el runtime externo: la app
   empaquetada). Por eso la fase 2 arranca por confirmar single-writer (abajo).
3. **Eras de formato: 2058/5864 `.sent` (35%) sin campo `id`**, con patrón
   **temporal** (una era vieja) y no por-autor. El sobre ya cambió una vez sin
   migración → un formato que mutó una vez puede tener más de un productor vivo;
   por eso la precondición no era burocracia.

## Fase 2 — confirmación single-writer (precondición, cumplida)

Método: enumeración completa de writers de `agents/*/inbox/*.json`, dos capas.

- **Fuente (`src/`, rama `t726-andy` sobre `main=0714881`)**: el único write de un
  archivo de mensaje en un inbox es `deliver()` (`src/main/hive.ts`), vía
  `atomicWriteJson` (tmp+rename). Sus call sites (8) son todos la vía
  routeOnce/send/bounce. Todo lo demás que escribe hive.ts es registry/fleet/
  identity/memory/PROTOCOL/board/shims; `teamlink` escribe estado propio con paths
  acotados (gate t-717); renderer/shared/index.ts: cero writes a inbox.
- **Helpers `bin/`**: ninguno escribe inboxes (el único match de "inbox" es el nombre
  de un canal IPC en un selftest).
- **Runtime vivo**: la copia entregada es byte-identical al `.sent` original (python,
  hoy, 3 mensajes de muestra) — consistente con un único writer que serializa el
  mismo objeto. La app viva (0.4.650) es anterior al parche: no estampa nada.
- **Salvedad honesta**: single-writer vale para el código del harness. Un humano o un
  script pueden soltar archivos a mano en un inbox — exactamente por eso el campo lo
  escribe el router y no el emisor, y por eso ausencia = "desconocido", no "nunca
  llegó" ni "llegó ahora".

## Diseño (aprobado por god)

`deliver()` estampa `received_at: new Date().toISOString()` **en la copia entregada**,
sobreescribiendo cualquier valor declarado por el emisor **por construcción**. La
asimetría es el punto:

- `created_at` sigue siendo del emisor (comportamiento t-725 intacto);
- `received_at` es la medición que el emisor no puede hacer;
- el `.sent` original conserva los bytes del emisor (registro forense).

## Verificación

Probes en `test/t726-received-at.test.cjs` (la terna pedida + el control que faltaba):

1. **Caso común** (control que pidió god): mensaje normal, sin nada raro → el campo
   aparece, es ISO-8601 y corresponde a ESTA entrega (no un valor reutilizado).
2. **Probe forjado**: emisor manda `received_at: 2020-01-01...` → no sobrevive.
3. **Forense `.sent`**: la original en `.sent` conserva el valor forjado del emisor.
4. **Diferencial dentro del mismo sobre**: `created_at` absurdo del emisor se respeta
   y `received_at` router-estampado viaja al lado.

**Doble candado (hallazgo de fase 2, medido en código):** `normalize()` reconstruye
el sobre con whitelist de campos — un `received_at` del emisor ni siquiera llega a
`deliver()`: lo tumba el schema en ambas vías (`send` y `routeOnce`). El único
escritor del campo en una copia entregada es `deliver()`. La garantía observable no
depende de un solo mecanismo.

### Resultados (2026-09-18 ~22:2xZ)

- Rama `t726-andy` rebased sobre `main=0714881`, tip `e60348a`
  (`feat(t-726)`, 2 archivos: `src/main/hive.ts` +12/-1, test nuevo +101).
- Suite completa vía `hive/bin/heavy` (lock + node 22): **# tests 3284 / pass 3283 /
  skipped 1 / fail 0**. Forma sana: +4 tests sobre el par de main (3280/3279/1).
  **Par de la rama: (e60348a, 3284 / 3283 / 1).**
- tsc limpio (`typecheck:node` + `typecheck:web`).
- Mutation check post-commit (sacar el stamping de `deliver()`): tests **1, 2 y 4
  rojos** (el campo no aparece / el forjado sobrevive / el diferencial muere). Test 3
  queda verde de forma vacua en esa mutación: su aserción del lado entregado pasa
  con el campo ausente; su carga discriminativa es la del lado `.sent` (bytes del
  emisor intactos), que no cambia. 1, 2 y 4 rojos a la vez = los probes miden el
  mecanismo, no la suerte.

### Incidente de corrida (para el historial)

La primera corrida dio 12 fallas que **no eran del parche**: la red del host cayó a
mitad de `npm install` (ECONNRESET) y el postinstall de electron quedó roto
(`ERR_REQUIRE_ESM` en install.js → "Electron failed to install correctly"), lo que
tumba todos los `*.electron.test.cjs` + tests que cargan electron vía load-ts, y el
suite-lock-guard reclamó correr bajo `heavy`. Reparación: `dist/` + `path.txt` de
electron copiados desde el worktree principal (misma versión 43.7.0), suite bajo
`bin/heavy`. Control de arbol: `main` limpio corrido en paralelo dio 3280/3278/1
(la 1 = el mismo lock-guard, por correr suelto). Lección re-afirmada: **falla de
instrumento/entorno ≠ falla del código; comparar contra main antes de tocar el
parche**.
