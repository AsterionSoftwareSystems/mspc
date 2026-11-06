## [0.4.677] — @@DATE@@

**Español.** 0.4.676 con el arreglo de las cuentas de Claude, y **ASTRAL pasa a ser el control de versiones
por defecto** de MSPC; sigue la línea de 0.4.668 (0.4.670 y 0.4.671 quedaron congeladas). Cómo actualizar
otra instalación, y cómo volver a 0.4.676 si hace falta: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Cuentas de Claude.** god ahora tiene su propio selector de cuenta en su fila de motor (igual que
  cualquier worker), así que se lo puede pasar a otra cuenta desde la app cuando una llega a su tope
  semanal. Elegir **«Por defecto (Cuenta 1)»** a propósito ya no se revierte en cada reinicio. Cada
  arranque de Claude lleva su `CLAUDE_CONFIG_DIR` explícito (vacío en la cuenta por defecto) y nunca
  hereda el del entorno, así que un agente ya no puede quedar en la cuenta equivocada sin que se vea;
  cambiar la cuenta de un worker pide confirmación y lo reinicia, y la app muestra si la cuenta que corre
  no es la elegida. En Windows, una variable heredada con otras mayúsculas ya no pisa la de la cuenta
  (t-2116, Kevin).
- **ASTRAL es el control de versiones por defecto.** Los agentes aislados y los workers arrancan sobre
  ASTRAL en vez de git (el modo `git` sigue disponible y `auto` cae a git si ASTRAL no está). Cada store
  se abre una sola vez y se cierra bien; un chequeo al arrancar no puede tumbar el inicio de la app; el
  aviso de ASTRAL sigue reglas probadas (t-2062, Oscar). ASTRAL viaja **dentro** del paquete, en Linux y
  en Windows, con su núcleo nativo (t-2056, t-2096).
- **Volver a 0.4.676 está soportado.** 0.4.677 activa en cada store de ASTRAL que abre un lock lease
  (PN-1) que una versión anterior no entiende. Antes de bajar de versión, usá **Archivo → «Preparar los
  stores de ASTRAL para una versión anterior…»**: lo saca de los stores que esta corrida armó, no
  revierte nada más y no borra trabajo (t-2080, t-2062). La verificación completa en reposo viene
  **apagada**: frenaba el proceso principal hasta un minuto en stores grandes (t-2062).
- **Entregas que ya no se traban.** Un aviso escrito en la terminal de un agente y nunca enviado ya no
  retiene su cola para siempre sin que nada lo marque: ahora es una señal de trabado, con su propio
  banner, y el UNSTICK de god actúa en vez de responder que no hay nada (t-2077); la entrega ya no se rinde
  detrás de un borrador de comando `/` que dejó la propia app (t-2078); el Enter de un aviso ahora sí
  llega (t-2081); y un pedido de arranque de Kimi (u otro motor) sin comando usa su propio binario, no
  el de Claude (t-2076).
- **El tablero ya no se puede inflar ni vaciar en silencio.** Después del incidente de un `tasks.json`
  re-codificado por PowerShell que creció hasta 1,17 GB: hay un tope de tamaño, un archivo con acentos
  rotos («mojibake») se detecta y se restaura desde el último commit, el lock del hive se suelta bien y
  la ventana dice qué hive muestra (t-2085); restaurar desde el commit ya funciona con un tablero de
  más de 1 MiB (t-2089); y el latido del hive usa un reloj que no salta (t-2093).
- **Modelos al día.** Los catálogos de modelos de Codex, Antigravity, Copilot y los demás motores
  incluyen las versiones nuevas; las reemplazadas quedan como «legacy», no se borran (t-2091).
- **Windows: el estado de un agente en segundo plano ya no se congela** hasta que volvés a su pestaña
  (t-2113, Kevin).
<!-- UNRELEASED-ES -->

**English.** 0.4.676 with the Claude-accounts fix, and **ASTRAL becomes MSPC's default version control**;
still on the 0.4.668 line (0.4.670 and 0.4.671 are frozen). How to update another installation, and how
to go back to 0.4.676 if you need to: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Claude accounts.** god now has its own account picker in its engine row (like any worker), so it
  can be moved to another account from the app when one hits its weekly cap. An explicit **"Default
  (Account 1)"** choice no longer reverts on every restart. Every Claude start carries an explicit
  `CLAUDE_CONFIG_DIR` (empty on the default account) and never inherits the environment's, so an agent can
  no longer sit on the wrong account unseen; changing a worker's account asks first and restarts it, and
  the app shows when the running account is not the chosen one. On Windows, an inherited variable with
  different casing no longer overrides the account's (t-2116, Kevin).
- **ASTRAL is the default version control.** Isolated agents and workers start on ASTRAL instead of git
  (`git` mode is still there, and `auto` falls back to git when ASTRAL is missing). Each store is opened
  once and closed properly; a startup check cannot take the app's start down; the ASTRAL banner follows
  tested rules (t-2062, Oscar). ASTRAL ships **inside** the package, on Linux and Windows, with its
  native core (t-2056, t-2096).
- **Going back to 0.4.676 is supported.** 0.4.677 turns on a lock lease (PN-1) in every ASTRAL store it
  opens, which an older version does not understand. Before downgrading, use **File → "Prepare ASTRAL
  stores for an older version…"**: it removes it from the stores this run armed, rolls nothing else back
  and deletes no work (t-2080, t-2062). The idle full verify ships **off**: it held the main process for
  up to a minute on large stores (t-2062).
- **Deliveries that no longer get stuck.** A nudge typed into an agent's terminal and never sent no
  longer holds its queue forever with nothing flagging it: it is now a stuck signal with its own banner,
  and god's UNSTICK acts instead of answering there is nothing to do (t-2077); delivery no longer gives up
  behind a `/` command draft the app itself left (t-2078); a nudge's Enter now actually lands (t-2081);
  and a spawn request for Kimi (or any other engine) with no command uses its own binary, not Claude's
  (t-2076).
- **The board can no longer bloat or empty itself silently.** After the incident of a `tasks.json`
  re-encoded by PowerShell that grew to 1.17 GB: there is a size cap, a file with broken accents
  ("mojibake") is detected and restored from the last commit, the hive lock is released properly and the
  window says which hive it shows (t-2085); restoring from the commit now works for a board over 1 MiB
  (t-2089); and the hive heartbeat uses a clock that does not jump (t-2093).
- **Models up to date.** The model catalogs for Codex, Antigravity, Copilot and the other engines carry
  the new versions; superseded ones are kept as "legacy", never deleted (t-2091).
- **Windows: a background agent's status no longer freezes** until you go back to its tab (t-2113,
  Kevin).
<!-- UNRELEASED-EN -->
