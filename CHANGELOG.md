# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.682] — 2026-12-05

**Español.** 0.4.681 con Codex y Kimi funcionando como Claude. Cómo actualizar: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Los errores de Codex y Kimi ahora se ven.** Si Codex o Kimi terminan un turno por límite de uso o por
  un problema de inicio de sesión, la app deja de insistirle a ese agente hasta la hora en que se renueva
  el límite y lo dice en una sola tarjeta, que no pausa nada si la cerrás. Antes el agente parecía quieto
  y se le volvía a escribir cada minuto, por horas (t-2138).
- **Entrega más confiable para Codex y Kimi:** la app confirma la entrega con el registro del propio
  motor, y deja de repetir el mismo aviso cada minuto si el agente no cambió nada (espera cada vez más,
  hasta 30 minutos).
- **Codex se actualiza desde la app:** en Ajustes → cuentas de Codex se ve la versión instalada y la
  última, con un botón para actualizar. Nunca corta un turno: detiene los agentes de Codex, instala y los
  retoma en su misma sesión. Los agentes ya no muestran el aviso de actualización de Codex.
- **Varias cuentas de Codex trabajando juntas (Plus + Pro):** si la cuenta de un agente llega a su
  límite, la app lo pasa a la siguiente cuenta con margen y retoma su sesión. El orden se elige en
  Ajustes (por defecto Pro primero).
- **Selector de modelos de Codex al día** con la lista del Codex instalado; los modelos que tu Codex no
  conoce aparecen marcados «requiere actualizar Codex».
- **Claude: Fable 5.2, Mythos 5.2 y Mythos 5.1** (estos dos con acceso restringido) en el selector, con
  sus precios. Nada más cambia para Claude.

**English.** 0.4.681 with Codex and Kimi working the way Claude does. How to update: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Codex and Kimi errors are visible now.** When Codex or Kimi ends a turn on a usage limit or a login
  problem, the app stops nudging that agent until the limit resets and says so on one card, which pauses
  nothing if you close it. Before, the agent looked idle and was re-nudged every minute for hours (t-2138).
- **More reliable delivery for Codex and Kimi:** delivery is confirmed by the engine's own record, and the
  same nudge is no longer repeated every minute when nothing changed (it waits longer each time, up to
  30 minutes).
- **Codex updates from the app:** Settings → Codex accounts shows the installed and latest versions with
  an update button. It never interrupts a turn: it stops the Codex agents, installs, and resumes each one
  in its own session. Agents no longer show Codex's own update prompt.
- **Several Codex accounts working together (Plus + Pro):** when an agent's account hits its limit, the
  app moves it to the next account with headroom and resumes its session. The order is set in Settings
  (Pro first by default).
- **Codex model picker up to date** with the installed Codex's own list; models your Codex does not know
  are marked "needs Codex update".
- **Claude: Fable 5.2, Mythos 5.2 and Mythos 5.1** (the last two restricted access) in the picker, with
  their prices. Nothing else changes for Claude.

## [0.4.681] — 2026-11-06

**Español.** 0.4.680 con ASTRAL al día. Cómo actualizar: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: vuelven el núcleo nativo y el vigilante de archivos de ASTRAL.** 0.4.679 y 0.4.680 los
  apagaban en Windows porque hacían caer la app. ASTRAL 8f2dc66 los corrigió (ahora se enlazan al proceso
  de la app y no a un `node.exe` del disco), así que Windows vuelve a usarlos como Linux. Quien prefiera
  seguir sin ellos puede poner `ASTRAL_NATIVE=off` o `ASTRAL_WATCH=off` en el entorno: se siguen
  respetando (t-2135).

**English.** 0.4.680 with ASTRAL brought up to date. How to update: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: ASTRAL's native core and file watcher are back.** 0.4.679 and 0.4.680 turned them off on
  Windows because they crashed the app. ASTRAL 8f2dc66 fixed them (they now bind to the app's own process,
  not to a `node.exe` on disk), so Windows uses them again, as Linux does. To stay without them, set
  `ASTRAL_NATIVE=off` or `ASTRAL_WATCH=off` in the environment: both are still honoured (t-2135).

## [0.4.680] — 2026-11-06

**Español.** 0.4.679 con un arreglo urgente para Windows. Cómo actualizar:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: `/login` vuelve a guardar en la cuenta «Por defecto».** Con la cuenta de Claude por
  defecto, cada agente arrancaba con `CLAUDE_CONFIG_DIR` vacío y `/login` no podía guardar el inicio de
  sesión. Ahora, en la cuenta por defecto, esa variable no llega al agente en ningún sistema: ni vacía,
  ni con una carpeta, ni heredada del entorno (por ejemplo, un `setx` viejo); un perfil real no cambia
  (t-2133, Kevin).
- **Si usaste la cuenta «Por defecto» en 0.4.677 a 0.4.679:** revisá las carpetas de trabajo de tus
  agentes. Puede haber carpetas sueltas `projects/`, `backups/`, `plugins/` o `sessions/`: son datos de
  Claude que quedaron ahí por error, no parte de tu proyecto (t-2133).

**English.** 0.4.679 with an urgent Windows fix. How to update: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: `/login` saves again on the "Default" account.** On the default Claude account every agent
  started with an empty `CLAUDE_CONFIG_DIR`, and `/login` could not save the sign-in. Now, on the default
  account, that variable never reaches the agent on any system: not empty, not a folder, not inherited
  from the environment (an old `setx`, for example); a real profile is unchanged (t-2133, Kevin).
- **If you used the "Default" account on 0.4.677 to 0.4.679:** check your agents' working folders. There
  may be stray `projects/`, `backups/`, `plugins/` or `sessions/` folders: Claude data that landed there by
  mistake, not part of your project (t-2133).

## [0.4.679] — 2026-11-06

**Español.** 0.4.678 con un arreglo urgente para Windows, donde 0.4.678 no abría. Cómo actualizar:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: la app vuelve a abrir.** El núcleo nativo de ASTRAL hacía caer la app en Windows antes de
  mostrar la ventana. En Windows ASTRAL ahora usa siempre su núcleo JavaScript y nunca carga sus módulos
  nativos (núcleo ni vigilante de archivos), sea cual sea la configuración (t-2131).

- **Ya no se cierra en silencio si hay otra copia abierta.** Si otra copia de la app sigue corriendo, en
  Windows aparece un aviso a los 3 segundos: **«Salir»** (por defecto) o **«Cerrarla y abrir esta»**, que
  cierra solo las copias tuyas de la app, con sus agentes, y la vuelve a abrir una sola vez (también la
  versión portable). Y abrir la app otra vez cuando la que corre no tiene ventana ahora muestra una
  (t-2131).

**English.** 0.4.678 with an urgent fix for Windows, where 0.4.678 did not open. How to update:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: the app opens again.** ASTRAL's native core crashed the app on Windows before its window
  appeared. On Windows ASTRAL now always uses its JavaScript core and never loads its native modules (core
  or file watcher), whatever the settings say (t-2131).

- **No more silent exit when another copy is open.** If another copy of the app is still running, Windows
  shows a prompt after 3 seconds: **"Quit"** (the default) or **"Close it and open this one"**, which closes
  only your own copies of the app, with their agents, and reopens it once (the portable build too). And
  starting the app again when the running one has no window now shows one (t-2131).

## [0.4.678] — 2026-11-06

**Español.** Una release de arreglos sobre 0.4.677; sigue la línea de 0.4.668 (0.4.670 y 0.4.671 quedaron
congeladas). Cómo actualizar otra instalación, y cómo volver a una versión anterior si hace falta:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: el estado de un agente en segundo plano ya no se congela** hasta que volvés a su pestaña
  (t-2113, Kevin).
- **Windows: la terminal de un agente usa el `PATH` correcto.** El `Path` que Windows hereda ya no queda
  duplicado, con otras mayúsculas, al lado del `PATH` que arma la app, así que el agente ya no puede correr
  con el `PATH` viejo (t-2121).
- **El freno de circuito ya no pausa a un agente que corre la suite de tests.** Correr la suite compartida, o
  esperar su turno en la cola, ahora cuenta como progreso: el agente ya no recibe un aviso de «estás en loop»
  a mitad de la suite (t-2126, Kevin).
- **Cada release queda atada al ASTRAL que fija `main`.** `vendor/astral-scm.pin` registra qué commit de
  ASTRAL se puede publicar, y el empaquetado se niega si lo que va adentro no es ese, o si es el stub
  (t-2111, Oscar). El paso que vendoriza ASTRAL ya no escribe dentro del stub versionado (t-2125) y, en modo
  release, falla si no se le da una fuente de ASTRAL (t-2124); el workflow de CI vendoriza ASTRAL en el pin
  (t-2123); y el test del ASTRAL empaquetado mide la copia que se publica (t-2119).

**English.** A fixes release on top of 0.4.677; still on the 0.4.668 line (0.4.670 and 0.4.671 are frozen).
How to update another installation, and how to go back to an earlier version if you need to:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Windows: a background agent's status no longer freezes** until you go back to its tab (t-2113,
  Kevin).
- **Windows: an agent's terminal gets the right `PATH`.** The `Path` Windows passes down no longer sits,
  with different casing, next to the `PATH` the app builds, so an agent can no longer run on the stale
  `PATH` (t-2121).
- **The circuit breaker no longer pauses an agent that is running the test suite.** Running the shared
  suite, or waiting for its turn in the queue, now counts as progress: the agent no longer gets a "you are
  looping" warning halfway through the suite (t-2126, Kevin).
- **Every release is tied to the ASTRAL that `main` pins.** `vendor/astral-scm.pin` records which ASTRAL
  commit may ship, and packaging refuses when what goes inside is not that one, or is the stub (t-2111,
  Oscar). The step that vendors ASTRAL no longer writes into the tracked stub (t-2125) and, in release
  mode, fails when it is given no ASTRAL source (t-2124); the CI workflow vendors ASTRAL at the pin
  (t-2123); and the packaged-ASTRAL test measures the copy that ships (t-2119).

## [0.4.677] — 2026-11-06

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
- El disparador de auto-compactación ahora también se activa por un tope ABSOLUTO de tokens
  (200k por defecto), además del porcentaje de siempre — en una ventana de ~1M, una sesión
  puede estar al 33% y nunca cruzar ni el piso de ventana-grande (40%), re-leyendo cientos de
  miles de tokens de caché en cada turno para siempre. **Este tope aplica a toda la flota al
  actualizar**, no sólo a los agentes piloto de abajo (t-2025, Kevin).
- Nuevo escalón "rotate" (apagado por defecto, y sólo para los agentes en la lista piloto):
  en vez de resumir o vaciar el contexto, termina la sesión de Claude Code y arranca una
  sesión nueva (sin `--resume`), sembrada con un aviso corto que le dice al agente que lea su
  memory.md y su bandeja — no se le pega el contenido de memory.md como mensaje (t-2025, Kevin).
- Windows: una actualización de npm interrumpida a medias (otro agente claude vivo tenía
  `claude.exe` abierto) podía dejar el shim sh sin extensión de npm, pero sin su `claude.cmd`
  — MSPC lo daba por "instalado" y cada arranque fallaba con "no se reconoce como comando".
  Ahora ese caso se detecta por separado (tarjeta "instalación rota", sin disparar el
  reinstalador automático) y los agentes claude en Windows arrancan con
  `DISABLE_AUTOUPDATER=1`, para que el propio auto-updater de una sesión viva no choque con
  las de las demás — esto también apaga el auto-update nativo de `claude.exe`, no sólo el de
  npm (t-2029, Kevin).
- Al cerrar un agente aislado (worktree propio) que NO es un worker efímero, MSPC hacía
  `git worktree remove --force` de inmediato — si tenía cambios sin commitear o commits sin
  integrar, se descartaban sin aviso. Ahora pasa por el mismo chequeo que ya tenían los
  workers: si el árbol está sucio o adelantado a su rama base, el worktree se preserva (no se
  borra) y se avisa a god con la ruta y el comando para recuperarlo a mano; sólo se borra
  cuando está limpio e integrado, igual que antes (t-2034, Kevin).
- Primer paso de la integración con ASTRAL (motor de control de versiones piloto, aparte):
  nuevo `src/main/scm/` con el contrato compartido (tipos, `gitBackend` que envuelve git.ts
  sin cambiar su comportamiento, y un `select(git|astral|auto)` que elige el backend UNA sola
  vez y nunca lo cambia a mitad de camino). El modo por defecto sigue siendo `git` — ningún
  comportamiento cambia para nadie que no lo pida. ASTRAL se carga sólo si está instalado (un
  import dinámico opcional, nunca una dependencia del paquete); si no está presente, pedir el
  modo `astral` da un error accionable (dice qué paquete buscó) y el modo `auto` cae a `git`,
  registrado en el log. Sin UI nueva. (t-2033, Kevin).
- Ese adaptador ya está cableado: cuando un agente aislado o un worker arranca, MSPC elige el
  backend (git por defecto, configurable) y asigna el workspace a través de él — el camino
  `git` sigue siendo exactamente el de siempre (mismo gate de t-2034 incluido, ahora dentro del
  adaptador). El evento `kind:"scm"` de cada asignación/liberación llega al log del hive, con el
  modo y el motivo de cualquier caída a `git` incluidos; la tarjeta de un worker (`HiveTask.scm`)
  queda enlazada cuando el pedido de spawn corresponde a una tarjeta real. Si se pidió el modo
  `astral` puntualmente y no se puede entregar, el agente NO arranca en el cwd compartido sin
  aislar — el spawn falla con una tarjeta accionable que dice qué falta y cómo arreglarlo; los
  modos `git`/`auto` no cambian. (t-2036, Kevin).
- Ese fail-closed del modo `astral` tenía un agujero: si el cwd NO era un repo git en
  absoluto, el chequeo entero se saltaba (incluido el fail-closed) y el agente arrancaba igual
  en el cwd compartido, sin aislar — el único caso que el guardia anterior no veía. Ahora un
  cwd sin repo también cuenta como motivo para fallar cerrado cuando se pidió `astral`
  puntualmente; los modos `git`/`auto` siguen exactamente igual (seguir sin intentar aislar en
  un cwd sin repo, sin ninguna línea nueva en el log). La línea de arreglo de esa tarjeta
  decía "instalá ASTRAL o cambiá a git/auto" para TODOS los motivos — para este en particular
  es el consejo equivocado (cambiar de modo sólo trae de vuelta el cwd compartido sin aislar,
  en silencio); ahora este motivo tiene su propia línea ("arrancá el agente en un repo Git")
  (t-2042, Kevin; N1 de Kelly).
- Nueva pestaña "Equipo" → cuarentena de ASTRAL: lo que ASTRAL no pudo recuperar solo (proceso
  vivo, cambios sin capturar, o algo que todavía no puede probar seguro) ahora se ve en MSPC, y
  un humano puede confirmar el borrado de UNA entrada puntual — ASTRAL vuelve a chequear justo
  antes de borrar, así que la confirmación nunca se salta el chequeo de proceso vivo o trabajo
  sin capturar. Sin ASTRAL configurado (el caso de casi todos), la sección no aparece y no se
  intenta nada — ningún comportamiento cambia. Acordado con el lado ASTRAL como plomería propia
  de ese backend, afuera del contrato compartido v1. La confirmación de borrado se mueve a un
  diálogo nativo del sistema operativo, mostrado y esperado desde el proceso principal ANTES de
  construir el contexto humano — nada en el renderer (consola del inspector, otro camino futuro)
  puede saltarse ese diálogo y conseguir un borrado marcado como confirmado por un humano sin que
  un humano haya clickeado realmente "Borrar". Ese diálogo ahora nombra la entrada real que va a
  borrar (ubicación original, ruta en cuarentena, fecha) en vez de texto fijo igual para cualquier
  id — y una entrada que ASTRAL ya sabe que no puede borrar (`deletable:'no'`) ni siquiera abre el
  diálogo, porque preguntar "¿estás seguro?" sobre algo que se va a rechazar igual no es honesto.
  Arreglo interno chico: MSPC esperaba que listar la cuarentena fuera sincrónico, pero el ASTRAL
  committeado en el otro lado es asincrónico (toma el lock del store) — sin el `await`, el borrado
  moría en silencio (sin perder nada, pero sin funcionar) (t-2045, Kevin; N4 de Jim, F1 y F2 de su
  re-pase).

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
- The auto-compact trigger now also fires on an ABSOLUTE token ceiling (200k by default), in
  addition to the existing percentage — on a ~1M window, a session can sit at 33% and never
  cross even the large-window floor (40%), re-reading hundreds of thousands of cached tokens
  every turn forever. **This ceiling applies fleet-wide on upgrade**, not only to the pilot
  agents below (t-2025, Kevin).
- New "rotate" rung (off by default, and only for agents on the pilot allowlist): instead of
  summarizing or clearing context, ends the Claude Code session and starts a fresh one (no
  `--resume`), seeded with a short notice telling the agent to read its own memory.md and
  inbox — memory.md's content is not pasted into that message (t-2025, Kevin).
- Windows: a half-finished npm update (another live claude session had `claude.exe` open)
  could leave npm's extensionless sh shim behind without its `claude.cmd` sibling — MSPC
  treated that as "installed" and every spawn then failed with "not recognized as a command".
  That case is now detected on its own (a "broken install" card, without triggering the
  auto-installer again) and claude agents on Windows now spawn with `DISABLE_AUTOUPDATER=1`,
  so one live session's own auto-updater can no longer collide with every other agent's
  running `claude.exe` — this also disables `claude.exe`'s own native self-update, not just
  the npm one (t-2029, Kevin).
- Tearing down an isolated agent (its own worktree) that is NOT an ephemeral worker used to
  `git worktree remove --force` it immediately — any uncommitted or unintegrated work was
  discarded with no warning. It now goes through the same gate workers already had: a dirty
  or ahead-of-base tree is PRESERVED (not removed), and god is told the path plus the command
  to reclaim it by hand; it's still removed, same as before, once clean and integrated
  (t-2034, Kevin).
- First step of ASTRAL integration (a pilot source-control engine, kept separate): new
  `src/main/scm/` with the shared contract (types, a `gitBackend` that wraps git.ts with zero
  behaviour change, and a `select(git|astral|auto)` that picks the backend ONCE and never
  switches mid-flight). The default mode stays `git` — nobody's behaviour changes unless they
  opt in. ASTRAL loads only if it's actually installed (an optional dynamic import, never a
  package dependency); when it isn't present, requesting `astral` mode gives an actionable
  error (names the package it looked for) and `auto` falls back to `git`, logged. No new UI.
  (t-2033, Kevin).
- That adapter is now wired in: when an isolated agent or a worker starts, MSPC picks the
  backend (git by default, configurable) and allocates its workspace through it — the `git`
  path is exactly the same as always (t-2034's gate included, now living inside the adapter).
  Every allocation/release's `kind: "scm"` event reaches the hive log, carrying the mode and
  the reason for any fallback to `git`; a worker's card (`HiveTask.scm`) gets linked when its
  spawn request happens to correspond to a real card. If `astral` mode was asked for
  specifically and can't be delivered, the agent does NOT start in the shared, un-isolated cwd
  instead — the spawn fails with an actionable card naming what's missing and how to fix it;
  `git`/`auto` are unchanged. (t-2036, Kevin).
- That `astral` fail-closed guard had a gap: a cwd that wasn't a git repository AT ALL used to
  skip the whole check (fail-closed included), so the agent still started on the shared,
  un-isolated cwd — the one case the earlier guard never saw. A non-repo cwd now also fails
  closed when `astral` was requested specifically; `git`/`auto` are unchanged (still no
  isolation attempted outside a repo, no new log line either). That card's fix line said
  "install ASTRAL or switch to git/auto" for EVERY cause — wrong advice for this one
  specifically (switching mode would just silently bring back the un-isolated shared cwd);
  this cause now gets its own line ("start the agent in a Git repository") (t-2042, Kevin;
  Kelly's N1).
- New "Team" tab → ASTRAL quarantine section: what ASTRAL couldn't reclaim on its own (a live
  process, uncaptured changes, or something it can't yet prove safe) is now visible in MSPC, and
  a human can confirm deleting ONE specific entry — ASTRAL re-checks right before deleting, so a
  confirmation never skips the live-process or uncaptured-work check. With no ASTRAL configured
  (almost everyone today), the section never appears and nothing is even attempted — no
  behaviour change. Agreed with the ASTRAL side as that backend's own plumbing, outside the
  shared v1 contract. The delete confirmation moved into a NATIVE OS dialog, shown and awaited
  in the main process BEFORE it ever builds the human-actor context — nothing in the renderer
  (devtools, a future path) can click through that dialog on a human's behalf, so a delete can
  never be tagged as human-confirmed without a real "Delete" click in it. That dialog now names
  the actual entry it's about to delete (original location, quarantine path, date) instead of
  identical fixed text for any id — and an entry ASTRAL already knows it can't delete
  (`deletable:'no'`) never even opens the dialog, since asking "are you sure?" about something
  that's going to be refused regardless isn't an honest confirmation. Small internal fix: MSPC
  assumed listing the quarantine was synchronous, but the committed ASTRAL side is async (it
  takes the store's own lock) — without the `await`, the delete died silently (nothing lost, it
  just didn't work) (t-2045, Kevin; Jim's N4, F1 and F2 from his re-pass).

## [0.4.676] — 2026-10-10

**Español.** 0.4.675 con arreglos para el cierre («closing time»), el archivo de tarjetas y los paquetes;
sigue la línea de 0.4.668 (0.4.670 y 0.4.671 quedaron congeladas). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- «Closing time» ya no espera para siempre el OK de agentes que pausaste: a un agente pausado no le llega
  nada, así que nunca podía responder y la app no cerraba sola. Ahora no se lo espera, el aviso de salida
  dice a quiénes no espera y por qué, y si reanudás a uno a mitad del cierre vuelve a la lista de
  espera; cancelar el cierre borra sólo los avisos del cierre, no otras notas que el agente tenía
  pendientes (t-2023, Oscar).
- Las tarjetas guardan cuándo pasaron a `done` (`doneAt`), y el archivo automático cuenta los 7 días
  desde ahí; las que ya estaban terminadas siguen con la fecha de antes. Una tarjeta `done` ya no queda
  en el tablero PREGUNTAME por una pregunta que nadie contestó (el historial no se toca), y una tarjeta
  terminada no se puede proponer para delegar a otro equipo (t-2006, Oscar).
- Paquetes más livianos: ya no llevan el código fuente C++ del módulo de SQLite (`better-sqlite3/src`)
  en ninguna plataforma (t-2020, Dwight).

**English.** 0.4.675 with fixes for closing time, card archiving and the packages; still on the 0.4.668
line (0.4.670 and 0.4.671 are frozen). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- Closing time no longer waits forever for the OK of agents you paused: a paused agent receives
  nothing, so it could never answer and the app never closed on its own. They are not waited for now,
  the quit dialog says who is not being waited for and why, and an agent you resume mid-shutdown goes
  back on the waiting list; cancelling the shutdown clears only the closing-time notes, not other notes
  the agent had pending (t-2023, Oscar).
- Cards record when they reached `done` (`doneAt`), and automatic archiving counts the 7 days from
  there; cards that were already finished keep the old date. A `done` card no longer stays on the ASK ME
  board for a question nobody answered (history is untouched), and a finished card cannot be proposed
  for offload to another team (t-2006, Oscar).
- Lighter packages: no platform ships the C++ source of the SQLite module (`better-sqlite3/src`) any
  more (t-2020, Dwight).

## [0.4.675] — 2026-10-08

**Español.** 0.4.674 con arreglos para pantallas chicas, Equipos, motores que faltan y Windows; sigue la
línea de 0.4.668 (0.4.670 y 0.4.671 quedaron congeladas). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- La ventana principal entra en la pantalla donde se abre: el mínimo de 1280x800 se mantiene donde
  entra y, donde no, baja a 960x600, y el tamaño guardado se recorta al área útil. En una pantalla de
  1366x768 la ventana ya no nace más grande que la pantalla y se puede achicar (t-2010).
- Equipos: si el puerto de emparejamiento (53318) está ocupado al arrancar, la app reintenta sola (1, 2,
  4, 8, 16 segundos y después cada minuto, hasta 10 minutos) en vez de quedarse sin recibir hasta
  reiniciar; un permiso negado no se reintenta (t-2015).
- Si falta la CLI del motor de un agente (claude, codex, kimi…) o no inició sesión, la app lo dice: qué
  falta y cómo instalarlo, y si un agente no arranca muestra el código de salida y las últimas líneas de
  la terminal (t-2016).
- Windows: una CLI instalada con la app abierta (Kimi, por ejemplo) se encuentra sin reiniciar (se relee el
  PATH del registro); el instalador corre como mucho una vez por motor y por sesión, sin la barra de
  progreso que lo volvía lentísimo; y un agente sin sesión iniciada queda marcado (t-2017).
- Agentes trabados por horas: un aviso que quedó escrito en la terminal sin enviarse ya no retiene al
  agente para siempre (t-2021, Kevin).
- Claude Haiku 5.5 en el selector de modelos del motor claude, con su precio (t-2018).
- Paquetes más livianos: ya no llevan el código fuente de SQLite (`better-sqlite3/deps`, unos 10 MB)
  en ninguna plataforma (t-2019).

**English.** 0.4.674 with fixes for small screens, Teams, missing engines and Windows; still on the
0.4.668 line (0.4.670 and 0.4.671 are frozen). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- The main window fits the screen it opens on: the 1280x800 minimum stays where it fits and otherwise
  drops to 960x600, and a saved size is clamped to the work area. On a 1366x768 screen the window is no
  longer born bigger than the screen, and it can be resized (t-2010).
- Teams: if the pairing port (53318) is busy at startup, the app retries by itself (1, 2, 4, 8, 16
  seconds, then every minute, for up to 10 minutes) instead of receiving nothing until a restart; a
  permission denial is not retried (t-2015).
- If an agent's engine CLI (claude, codex, kimi…) is missing or not signed in, the app says so: what is
  missing and how to install it, and when an agent fails to start it shows the exit code and the
  terminal's last lines (t-2016).
- Windows: a CLI installed while the app is open (Kimi, for example) is found without a restart (the
  registry PATH is re-read); the installer runs at most once per engine per session, without the
  progress bar that made it crawl; and an agent that is not signed in is flagged (t-2017).
- Agents stuck for hours: a nudge left typed in the terminal but never sent no longer holds the agent
  forever (t-2021, Kevin).
- Claude Haiku 5.5 in the claude engine's model picker, with its pricing (t-2018).
- Lighter packages: no platform ships SQLite's source code any more (`better-sqlite3/deps`, about
  10 MB) (t-2019).

## [0.4.674] — 2026-10-06

**Español.** 0.4.673 con arreglos de integridad del hive y archivo automático de tarjetas; sigue la línea de 0.4.668 (0.4.670 y 0.4.671
quedaron congeladas). Cómo actualizar otra instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- Un `.git/HEAD.lock` viejo que dejó un git muerto ya no frena en silencio todos los commits del hive: se
  borra con la misma regla que `index.lock` (viejo y sin ningún git vivo que lo tenga) y queda en el log
  (t-2003, upstream `8cb110fe`).
- El `gc` automático de git en el hive corre dentro del commit (`gc.autoDetach=false`) en vez de seguir
  escribiendo en segundo plano después (t-2003, upstream `dc735643`).
- Un mensaje de outbox con saltos de línea literales dentro de un texto se repara y se entrega en vez de
  ir a cuarentena; cualquier otro JSON roto sigue yendo a cuarentena (t-2003, upstream `ce684c58`).
- Las tarjetas `done` que llevan 7 días sin cambios pasan de `tasks.json` a `tasks-archive.json` (al
  arrancar y cada 6 horas), así el tablero que se lee todo el tiempo no crece para siempre. No se pierde
  nada: el archivo se escribe antes de sacarlas, queda en el mismo repo del hive, se puede leer y
  sigue apareciendo en la búsqueda del hive. No se
  archivan las tarjetas con una pregunta abierta al humano ni las que no tienen fecha. Se apaga con
  `taskArchiveEnabled: false` en la config (t-2004, Oscar).

Los tres arreglos de t-2003 se reimplementaron a partir de [HarnessMD/munder-difflin](https://github.com/HarnessMD/munder-difflin)
(licencia MIT, © 2026 Chaitanya Giri).

**English.** 0.4.673 with hive integrity fixes and automatic card archiving; still on the 0.4.668 line (0.4.670 and 0.4.671 are
frozen). How to update another installation: [`docs/UPDATING.md`](docs/UPDATING.md).

- A stale `.git/HEAD.lock` left by a dead git no longer silently blocks every hive commit: it is removed by
  the same rule as `index.lock` (old, and no live git holds it) and the removal is logged (t-2003,
  upstream `8cb110fe`).
- git's automatic `gc` in the hive runs inside the commit (`gc.autoDetach=false`) instead of going on
  writing in the background afterwards (t-2003, upstream `dc735643`).
- An outbox message with literal line breaks inside a string is repaired and delivered instead of being
  quarantined; any other broken JSON is still quarantined (t-2003, upstream `ce684c58`).
- `done` cards that have not changed for 7 days move from `tasks.json` to `tasks-archive.json` (at
  startup and every 6 hours), so the board that is read all the time no longer grows for ever. Nothing is
  lost: the archive is written before they leave, lives in the same hive repo, stays readable and still
  shows up in the hive search. Cards
  with an open question to the human, or with no date, are not archived. Turn it off with
  `taskArchiveEnabled: false` in the config (t-2004, Oscar).

The three t-2003 fixes were reimplemented from [HarnessMD/munder-difflin](https://github.com/HarnessMD/munder-difflin)
(MIT license, © 2026 Chaitanya Giri).

## [0.4.673] — 2026-10-06

**Español.** 0.4.668 (`ff88f2b0`) con cuatro cambios chicos; 0.4.670 y 0.4.671 quedaron congeladas y no
entran. Cómo actualizar otra instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- Las instrucciones de los agentes (y el `PROTOCOL.md` del hive) recomiendan pasar siempre primero por el
  god del equipo para hablar o mandar un mensaje a otro equipo (t-2000).
- Detener un agente ya no puede matar procesos ajenos: antes del SIGKILL diferido al grupo se verifica que
  el grupo siga siendo del agente (t-2002, upstream `7e1ce3c2`, William Chase Kleinhenz).
- El estado de git lee bien los archivos renombrados (`--porcelain -z` trae dos rutas por renombre)
  (t-2002, upstream `895492f9`, TTAWDTT).
- Slack caído ya no deja colgada la app: responder en Slack y bajar archivos de Slack tienen timeout de
  socket (t-2002, upstream `b57ac767`, TTAWDTT).

Los tres arreglos de t-2002 vienen de [HarnessMD/munder-difflin](https://github.com/HarnessMD/munder-difflin)
(licencia MIT, © 2026 Chaitanya Giri), aplicados con `cherry-pick -x`.

**English.** 0.4.668 (`ff88f2b0`) with four small changes; 0.4.670 and 0.4.671 are frozen and not
included. How to update another installation: [`docs/UPDATING.md`](docs/UPDATING.md).

- The agents' instructions (and the hive's `PROTOCOL.md`) recommend always going through the team's god
  first to talk to or send a message to another team (t-2000).
- Stopping an agent can no longer kill someone else's processes: the delayed group SIGKILL first checks
  the group still belongs to the agent (t-2002, upstream `7e1ce3c2`, William Chase Kleinhenz).
- git status reads renamed files correctly (`--porcelain -z` carries two paths per rename) (t-2002,
  upstream `895492f9`, TTAWDTT).
- A Slack outage no longer hangs the app: Slack replies and Slack file downloads have socket timeouts
  (t-2002, upstream `b57ac767`, TTAWDTT).

The three t-2002 fixes come from [HarnessMD/munder-difflin](https://github.com/HarnessMD/munder-difflin)
(MIT license, © 2026 Chaitanya Giri), applied with `cherry-pick -x`.

## [0.4.668] — 2026-10-01

**Español.** Todo lo que llegó desde la 0.4.667 (`d9cce03d`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Una sola tarjeta por agente cuando su terminal queda trabada.** Antes, cada vez que un agente
  dejaba de recibir mensajes (por ejemplo, porque su suscripción no está paga) el piso abría otra
  tarjeta «terminal is stuck», y podían juntarse decenas por la misma causa. Ahora cada agente tiene
  como mucho una: si vuelve a pasar, la misma tarjeta lo cuenta («3 times since …») en vez de abrir
  otra. Una tarjeta nueva aparece recién después de que al agente le haya llegado de verdad un mensaje.
- **Descartarla o responderla pausa al agente, y el piso deja de preguntar.** Al responder o descartar
  esa tarjeta (o cerrarla o borrarla del tablero), el piso deja de mandarle mensajes automáticos a ese
  agente, de marcarlo como trabado y de abrirte tarjetas sobre él, hasta que lo reanudes.
- **Estado PAUSADO visible, y Reanudar desde el piso.** El agente aparece como **PAUSADO**, con el
  motivo y desde cuándo, en vez de «trabado». En la tira de controles de cada agente hay un botón
  «pausar hasta nuevo aviso» y, cuando está pausado, «reanudar». Al reanudar, el piso vuelve a
  intentar enseguida; si la terminal sigue trabada, te llega una sola tarjeta nueva.
- Las tarjetas viejas de este tipo no se borraron: la más nueva de cada agente pasa a contar las demás.

**English.** Everything since 0.4.667 (`d9cce03d`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **One card per agent when its terminal is stuck.** Before, every time an agent stopped receiving
  messages (for example, because its subscription is unpaid) the floor opened another "terminal is
  stuck" card, and dozens could pile up for one cause. Now each agent has at most one: if it happens
  again, the same card counts it ("3 times since …") instead of opening another. A new card appears
  only after a message has really reached the agent.
- **Dismissing or answering it pauses the agent, and the floor stops asking.** Answering or
  dismissing that card (or closing it, or deleting it from the board) stops the floor from sending
  that agent automatic messages, from marking it stuck and from opening cards about it, until you
  resume it.
- **A visible PAUSED state, and Resume from the floor.** The agent shows as **PAUSED**, with the
  reason and since when, instead of "stuck". Each agent's control strip has a "pause until further
  notice" button and, while paused, "resume". Resuming makes the floor try again right away; if the
  terminal is still stuck, you get a single new card.
- Older cards of this kind were not deleted: the newest one for each agent now counts the rest.

## [0.4.667] — 2026-09-30

**Español.** Todo lo que llegó desde la 0.4.665 (`f5fb8031`); no hay una 0.4.666, se saltó a
propósito. Cómo actualizar otra instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Cada cuenta muestra quién inició sesión, junto a un nombre que le ponés vos.** En Ajustes >
  Cuentas, en los selectores de cuenta de Agregar/Editar agente, en las tarjetas de agente y en la
  lista del modo foco, una cuenta se ve como «Trabajo · ana@ejemplo.com»: el nombre que elegiste y el
  email (o usuario) con el que se inició sesión. Sin sesión iniciada se ve solo el nombre; nada se
  inventa.
- **El nombre se pone en el mismo paso del inicio de sesión.** La ventana del inicio de sesión de
  Claude y de Codex tiene un campo «Nombre» arriba de la terminal, y cada cuenta tiene un botón
  «Nombre» para cambiarlo después. Las cuentas de Codex ahora también pueden tener nombre (la carpeta
  no cambia); si lo borrás, vuelve a verse el nombre de la carpeta.
- **Qué lee la app para saber quién inició sesión.** De Claude, solo el email que guarda la CLI en su
  registro de cuenta (`.claude.json`); el archivo de credenciales nunca se abre. De Codex, el email
  vive dentro de la sesión (`auth.json`): la app lee de ahí **solo el email** y nada más; ningún token
  se guarda, se copia ni se muestra. El texto de Ajustes > Cuentas lo dice así.

**English.** Everything since 0.4.665 (`f5fb8031`); there is no 0.4.666, it was skipped on purpose.
How to update another installation: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Each account shows who is logged in, next to a name you give it.** In Settings > Accounts, in the
  account pickers of Add/Edit Agent, on the agent cards and in focus mode's list, an account reads as
  "Work · ana@example.com": the name you chose and the email (or user name) the login used. With no
  login it shows the name only; nothing is made up.
- **The name is set in the same step as the login.** The Claude and Codex login window has a
  "Name" field above the terminal, and each account has a "Name" button to change it later. Codex
  accounts can now have a name too (the folder does not change); clearing it shows the folder name
  again.
- **What the app reads to know who is logged in.** For Claude, only the email the CLI keeps in its
  account record (`.claude.json`); the credentials file is never opened. For Codex, the email lives
  inside the login (`auth.json`): the app reads **only the email** from it and nothing else; no token
  is stored, copied or shown. The Settings > Accounts text says so.

## [0.4.665] — 2026-09-29

**Español.** Todo lo que llegó desde la 0.4.664 (`d31504d0`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Emparejar equipos cierra con un clic de cada lado, en cualquier orden.** Alcanza con que funcione
  una sola dirección de la red. Del otro lado aparece «X quiere emparejarse con esta computadora» con
  **Aceptar** e **Ignorar**.
- **Botón «Buscar equipos».** Está junto a Descubiertos y recorre la red local en el momento, sin
  esperar al próximo barrido.
- **Un mensaje a un equipo emparejado sale sin pedir permisos.** Se eliminó el permiso de
  «salida/enrutamiento», que ninguna pantalla mostraba y que frenaba los mensajes.
- **La sección de Equipos en la barra lateral quedó en lo esencial.** Lista, botones y una línea de
  estado; se eliminaron 7 controles que no hacían nada, y «Avanzado (fases futuras)» pasa a llamarse
  «Compartir».
- **Windows: la regla del Firewall cubre todas las redes, Pública incluida.** Vale para el instalador y
  para el botón de un clic; Windows pone como Pública cada red nueva, y con la regla anterior el
  emparejamiento no llegaba. El chequeo del Firewall ahora mira el perfil real de la red, y si Windows
  no informa ninguna red local dice que no lo sabe en vez de afirmar que todas son públicas. Si
  instalaste «solo para vos» o usás el portable, la app te pide reemplazar la regla una vez (ver
  [`docs/UPDATING.md`](docs/UPDATING.md)).
- **Modelos por defecto.** Un agente de Claude nuevo arranca en Opus 5.5 (Fable sigue disponible en el
  selector), el agente de trabajo usa Sonnet 5.5, y Crush recomienda GPT-5.6 Sol.

**English.** Everything since 0.4.664 (`d31504d0`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Pairing teams closes with one click on each side, in any order.** One working network direction is
  enough. The other side shows "X wants to pair with this machine" with **Accept** and **Ignore**.
- **A "Search for teams" button.** It sits next to Discovered and scans the local network right away,
  without waiting for the next sweep.
- **A message to a paired team goes out without asking for permissions.** The "outbound/routing"
  permission, which no screen showed and which held messages back, was removed.
- **The Teams section in the sidebar is down to the essentials.** A list, buttons and one status
  line; 7 controls that did nothing were removed, and "Advanced (later phases)" is now "Sharing".
- **Windows: the Firewall rule covers every network, Public included.** This applies to the installer
  and to the one-click button; Windows puts every new network on Public, and with the previous rule
  pairing never got through. The Firewall check now looks at the network's real profile, and when
  Windows reports no local network it says it does not know instead of claiming they are all Public.
  With an "only for me" install or the portable, the app asks you once to replace the rule (see
  [`docs/UPDATING.md`](docs/UPDATING.md)).
- **Default models.** A new Claude agent starts on Opus 5.5 (Fable is still offered in the picker), the
  worker agent uses Sonnet 5.5, and Crush recommends GPT-5.6 Sol.

## [0.4.664] — 2026-09-28

**Español.** Todo lo que llegó desde la 0.4.663 (`a96cab69`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **El catálogo de modelos está al día al 28-09-2026.** Llegan Claude Sonnet 5.5 (salió hoy), Grok
  4.7, Kimi K3 y K2.8 Preview, Gemini 3.8, 3.7 y 3.6 Flash en Antigravity, los Qwen 3.x más nuevos,
  DeepSeek Flash y Opus 5.5 en Copilot. **Para usar Sonnet 5.5 con Claude Code hace falta la versión
  2.1.284 o más nueva** de Claude Code (ver [`docs/UPDATING.md`](docs/UPDATING.md)).
- **Ningún modelo se quitó: los viejos quedan bajo «Ver más viejos».** El selector de modelos muestra
  primero los actuales; «Ver más viejos» despliega el resto y «Ver menos» los vuelve a plegar. Un
  agente que ya usa un modelo viejo sigue funcionando igual, y el selector lo sigue mostrando.
- **El contador de costos usa los precios correctos.** Se corrigieron los precios de Opus, Haiku,
  Sonnet 5 y Fable, que daban un gasto estimado distinto del real.
- **Mejoras internas.** El revisor de tildes en castellano ahora corre dentro de las pruebas del
  proyecto, comparando cada texto contra una base: una tilde que se pierde pone las pruebas en rojo.

**English.** Everything since 0.4.663 (`a96cab69`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **The model catalog is up to date as of 2026-09-28.** New: Claude Sonnet 5.5 (released today), Grok
  4.7, Kimi K3 and K2.8 Preview, Gemini 3.8, 3.7 and 3.6 Flash on Antigravity, the newest Qwen 3.x,
  DeepSeek Flash, and Opus 5.5 on Copilot. **Using Sonnet 5.5 with Claude Code needs Claude Code
  2.1.284 or newer** (see [`docs/UPDATING.md`](docs/UPDATING.md)).
- **No model was removed: the older ones sit under "Show older".** The model picker shows the current
  ones first; "Show older" unfolds the rest and "Show fewer" folds them again. An agent already using
  an older model keeps working as before, and the picker still shows it.
- **The cost counter uses the right prices.** The prices of Opus, Haiku, Sonnet 5 and Fable were
  corrected; they gave an estimated spend different from the real one.
- **Internal improvements.** The Spanish accent checker now runs inside the project's tests,
  comparing each text against a baseline: a lost accent turns the tests red.

## [0.4.663] — 2026-09-28

**Español.** Todo lo que llegó desde la 0.4.662 (`9678df9d`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Emparejar por dirección avisa cuando la dirección está mal escrita.** Si pegás una dirección con
  los corchetes o el formato mal puestos, la pantalla ahora dice «Esa dirección no está bien escrita.
  Revisa los corchetes y el formato, por ejemplo [fe80::1]:53318.» en vez de fallar sin explicar nada.
- **Los textos en castellano llevan sus tildes.** Se corrigieron 17 textos de la interfaz en es-AR (la
  sección de Equipos, delegar tareas y los avisos del recorrido de la red) que habían quedado sin
  tildes, y el proyecto suma una herramienta para revisarlos a mano.
- **La presencia de un equipo ya no depende de un fallo viejo.** El saludo de presencia podía marcar
  como caída a una máquina por un fallo anterior al intento en curso; ahora solo cuenta lo que pasó
  en ese intento. Y emparejar mientras un saludo estaba en camino ya no deja un fallo ni un recorrido
  de la red que nunca existieron.
- **Mejoras internas de robustez.** La prueba que garantiza un solo saludo de presencia a la vez ahora
  lee la estructura del código en lugar de buscar texto.

**English.** Everything since 0.4.662 (`9678df9d`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Pairing by address says when the address is written wrong.** If you paste an address with its
  brackets or format wrong, the screen now says "That address is not written correctly. Check its
  brackets and format, for example [fe80::1]:53318." instead of failing without explaining anything.
- **Spanish texts carry their accents.** 17 interface texts in es-AR (the Teams section, offloading
  tasks, and the network-scan notices) had lost their accents and were fixed, and the project gains a
  tool to review them by hand.
- **A team's presence no longer depends on an old failure.** The presence greeting could mark a
  machine as down because of a failure from before the current attempt; now only what happened in
  that attempt counts. And pairing while a greeting was on its way no longer leaves a failure or a
  network scan that never happened.
- **Internal robustness improvements.** The test guaranteeing one presence greeting at a time now
  reads the code's structure instead of searching its text.

## [0.4.662] — 2026-09-28

**Español.** Todo lo que llegó desde la 0.4.661 (`cf89de8c`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **La tarjeta de Equipos dice qué tanto miró el recorrido de la red.** Si el último escaneo se cortó
  antes de terminar, si miró solo algunas de tus interfaces de red, o si cubrió 254 direcciones por
  interfaz (que puede ser menos que toda tu subred), lo dice y avisa que una máquina **puede faltar** en
  la lista: nunca afirma que no hay nadie. Y el registro ya no anota un escaneo como completo si la
  parada llegó en medio.
- **«Comunicación entre equipos» apagada es apagada en todos lados.** Si el permiso faltaba o estaba
  mal escrito en la configuración, el envío lo tomaba como apagado pero el saludo y el recorrido de la
  red seguían: la pantalla decía apagado mientras la máquina seguía llamando. Ahora los dos caminos
  leen el permiso igual.
- **Un solo saludo de presencia a la vez.** Si un recorrido de la red tardaba más de los 15 segundos
  entre saludos, el siguiente se le superponía y podía marcar como caída a una máquina que sí había
  contestado. Ahora ese saludo se saltea, y queda anotado en el registro.
- **Las reglas que agrega el orquestador al protocolo del hive sobreviven a cada actualización.** Antes,
  cada arranque de una versión nueva reescribía `PROTOCOL.md` y borraba esas reglas; ahora vienen
  incluidas, y citan partes estables de las herramientas en lugar de números de línea.
- **Los binarios de cada release se publican con un script propio.** `tools/publish-build.sh` los deja
  en la carpeta de builds del hive con su sha256 verificado dos veces, sin pisar lo que ya había, con
  una vuelta atrás probada y el mismo resultado en cualquier idioma del sistema.
- **Interno: el repositorio pesa 12 MB menos.** Se quitó un bundle de Vite que se había subido por error
  en la raíz.

**English.** Everything since 0.4.661 (`cf89de8c`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **The Teams card says how much the network scan actually looked at.** If the last scan was cut
  short, looked at only some of your network interfaces, or covered 254 addresses per interface (which
  can be less than your whole subnet), it says so and warns that a machine **may be missing** from the
  list: it never claims nobody is there. And the log no longer records a scan as complete when the stop
  landed in the middle of it.
- **"Team communication" off is off everywhere.** If the permission was missing or malformed in the
  configuration, sending treated it as off but the greeting and the network scan kept going: the screen
  said off while the machine kept calling out. Both paths now read the permission the same way.
- **One presence greeting at a time.** If a network scan took longer than the 15 seconds between
  greetings, the next one overlapped it and could mark as down a machine that had answered. That
  greeting is now skipped, and the log says so.
- **Rules the orchestrator adds to the hive protocol survive every update.** Each launch of a new
  version used to rewrite `PROTOCOL.md` and drop those rules; they now ship with it, and they cite
  stable parts of the tooling rather than line numbers.
- **Each release's binaries are published by a dedicated script.** `tools/publish-build.sh` puts them
  in the hive's build folder with their sha256 checked twice, never overwriting what is there, with a
  tested rollback and the same result under any system language.
- **Internal: the repository is 12 MB lighter.** A Vite bundle committed by mistake at the root was
  removed.

## [0.4.661] — 2026-09-28

**Español.** Todo lo que llegó desde la 0.4.660 (`5af393dc`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Los equipos se encuentran aunque la red no deje pasar los anuncios.** Hasta ahora un equipo solo
  aparecía si su anuncio por multicast llegaba, y hay redes (muchas de Windows, routers que lo
  filtran) donde no llega nunca. Ahora, cada 15 segundos, a los equipos emparejados que no se oyen por
  multicast se les pregunta directo con un saludo TCP **firmado** —espaciando los intentos si una
  máquina no contesta—, y cada 5 minutos se recorre la red local (/24) buscando equipos nuevos, como
  hace LocalSend. Un equipo encontrado así es solo un candidato: igual hay que emparejarlo.
- **Parar corta la búsqueda al instante.** La parada de emergencia o apagar la comunicación entre
  equipos detienen el saludo y el recorrido en el momento, y lo que estaba en vuelo se descarta (el
  registro dice que se cortó).
- **La tarjeta de cada equipo emparejado tiene «Delegar una tarea…».** Elegís una de tus tarjetas
  abiertas y se abre el diálogo de delegar a ese equipo.
- **El diálogo de delegar vuelve a verse.** Desde hacía varias versiones quedaba tapado por el detalle
  de la tarea y parecía que el botón no hacía nada.
- **Mejoras internas de robustez.** Las pruebas de la interfaz usan el mismo `react/jsx-runtime` que
  la app, y un chequeo con el analizador de TypeScript impide volver a escribir uno a mano (el anterior,
  hecho a mano, no veía 51 de 570 archivos de prueba).

**English.** Everything since 0.4.660 (`5af393dc`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Teams find each other even when the network blocks announcements.** Until now a team only showed
  up if its multicast announcement arrived, and on some networks (many Windows setups, routers that
  filter it) it never does. Now, every 15 seconds, paired teams that are not heard over multicast are
  asked directly with a **signed** TCP greeting — backing off when a machine does not answer — and
  every 5 minutes the local network (/24) is scanned for new teams, the way LocalSend does. A team found
  this way is only a candidate: it still has to be paired.
- **Stopping cuts the search at once.** The emergency stop, or turning team communication off, stops
  the greeting and the scan immediately, and whatever was in flight is discarded (the log says it was
  cut short).
- **Each paired team's card has "Offload a task…".** You pick one of your open cards and the offload
  dialog opens for that team.
- **The offload dialog is visible again.** For several releases it sat behind the task detail, so the
  button looked like it did nothing.
- **Internal robustness improvements.** The interface tests use the same `react/jsx-runtime` as the
  app, and a TypeScript-parser check stops anyone hand-writing one again (the old hand-made scanner
  missed 51 of 570 test files).

## [0.4.660] — 2026-09-28

**Español.** Todo lo que llegó desde la 0.4.659 (`7e3a525b`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Los equipos emparejados ya se mandan mensajes.** Un agente puede escribirle a un agente de otra
  máquina emparejada con la dirección `<agente>@<equipo>` —por ejemplo `michael@<equipo>` llega al
  orquestador de ese equipo— y el mensaje aparece en la bandeja de ese agente, marcado con el equipo
  emparejado del que vino según **nuestra** lista de confianza, nunca según lo que diga el mensaje. La
  tarjeta de cada equipo emparejado muestra su **dirección, con un botón para copiarla**, y un botón
  **Enviar mensaje**.
- **«Enviado» solo cuando el otro equipo lo recibió.** Si el mensaje no se puede entregar, lo dice con
  el motivo exacto, en palabras que se pueden arreglar: comunicación entre equipos apagada en esta
  máquina, parada de emergencia, el equipo no tiene permiso para coordinar desde acá, dirección mal
  escrita, un agente que no existe en el otro equipo, mensaje más grande que 16 KiB, o demasiados
  mensajes seguidos a ese equipo.
- **Emparejar ya es dar permiso.** Antes dos máquinas se emparejaban y después no podían mandarse
  nada, porque los permisos entre equipos venían apagados y nada lo decía. Ahora emparejar activa
  intercambiar estado y hallazgos, enviar trabajo, **aceptar trabajo** de un equipo emparejado, y el
  permiso de coordinar de ese equipo. **Si ya tenías equipos emparejados, se activan una sola vez al
  primer arranque**; lo que no quieras se apaga en Configuración > Equipo (general o por equipo) y no
  se vuelve a activar solo. La parada de emergencia nunca se toca.
- **Sin mensajes duplicados tras reintentos o reinicios.** Un mensaje que el otro equipo reenvía
  (porque no le llegó la confirmación) se entrega una sola vez, también después de reiniciar la app:
  lo ya entregado se recuerda en disco, y la confirmación no se manda hasta que ese recuerdo está
  guardado de verdad.
- **La parada de emergencia y el techo de mensajes también valen para lo que entra.** Antes solo
  frenaban lo que salía de esta máquina; ahora un equipo emparejado que manda de más, o cualquier
  mensaje mientras la parada está puesta, se rechaza con el motivo.
- **El registro deja de llenarse con anuncios de equipos.** Cada equipo emparejado anuncia su presencia
  cada 30 segundos y cada anuncio escribía una línea: era casi la mitad del registro. Ahora se escribe
  solo cuando algo cambia (un equipo nuevo, uno que vuelve, una dirección distinta) más un resumen por
  hora.
- **El correo entre agentes de la misma máquina se archiva con su nombre de siempre.** Un cambio
  interno de esta versión, atrapado antes de publicarla, archivaba cada mensaje entregado como
  «rebotado»; no llegó a ninguna versión publicada.

**English.** Everything since 0.4.659 (`7e3a525b`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Paired teams can now message each other.** An agent can write to an agent on another paired
  machine at `<agent>@<team>` — for example `michael@<team>` reaches that team's orchestrator — and the
  message lands in that agent's inbox, tagged with the paired team it came from according to **our**
  trust list, never according to what the message claims. Each paired team's card shows its
  **address, with a copy button**, and a **Send message** button.
- **"Sent" only when the other team received it.** When a message cannot be delivered, it says so
  with the exact reason, in words you can act on: team communication off on this machine, emergency
  stop, that team is not allowed to coordinate from here, a mistyped address, an agent that does not
  exist on the other team, a message over 16 KiB, or too many messages to that team in a row.
- **Pairing is now the permission.** Two machines used to pair and then be unable to send each other
  anything, because the cross-team permissions shipped off and nothing said so. Pairing now turns on
  exchanging status and findings, sending work, **accepting work** from a paired team, and that team's
  permission to coordinate. **If you already had paired teams, they are turned on once, at the first
  launch**; whatever you do not want is turned off in Settings > Team (machine-wide or per team) and
  does not turn itself back on. The emergency stop is never touched.
- **No duplicate messages after retries or restarts.** A message the other team resends (because
  the confirmation did not reach it) is delivered once, also after the app restarts: what was
  delivered is remembered on disk, and the confirmation is not sent until that record is really saved.
- **The emergency stop and the message ceiling now apply to incoming messages too.** They used to
  hold only what left this machine; now a paired team sending too much, or any message while the stop
  is on, is refused with the reason.
- **The log no longer fills up with team announcements.** Each paired team announces itself every 30
  seconds and every announcement wrote a line: nearly half the log. Now a line is written only when
  something changes (a new team, one that returns, a different address) plus one summary per hour.
- **Mail between agents on the same machine is archived under its usual name.** An internal change in
  this release, caught before publishing, archived every delivered message as "bounced"; it never
  reached a published version.

## [0.4.659] — 2026-09-27

**Español.** Todo lo que llegó desde la 0.4.658 (`36e40c37`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Apagar y volver a prender el trabajo entre equipos ya no deja la app en negro — esta vez de
  verdad.** La 0.4.658 dijo que esto estaba resuelto y **no lo estaba**: en Windows, apagar el trabajo
  entre equipos y volver a prenderlo seguía poniendo la ventana en negro (error #300 de React). La
  causa era un estado de la lista de equipos declarado **después** de un `return` temprano, así que
  React contaba una cantidad distinta de hooks de un render al siguiente. Se movió, y ahora una prueba
  recorre exactamente tu camino —prender, apagar, prender— sobre el mismo componente, y otra impide
  volver a poner un hook debajo de un `return`.
- **Las máquinas emparejadas ya no pasan a «desconectado» a los pocos minutos.** La presencia de un
  equipo emparejado se calculaba con una hora que **solo se escribía al emparejar** y nunca se
  actualizaba, así que a los 90 segundos todo equipo emparejado figuraba desconectado, en cualquier
  sistema, aunque sus anuncios siguieran llegando cada 30 segundos. Ahora cada anuncio de un equipo
  emparejado renueva su presencia (en memoria; en disco solo se guarda la dirección, y solo si cambió).
- **Windows: el Firewall ya no deja sordo al trabajo entre equipos sin avisar.** El instalador, cuando
  instala **para todos los usuarios**, agrega la regla de entrada que hace falta (UDP para descubrir,
  TCP para emparejar y enviar, en el puerto de equipos, solo en redes privadas y de trabajo) y la quita
  al desinstalar. Cada vez que el trabajo entre equipos arranca en Windows, la app **comprueba** si esa
  entrada está de verdad permitida —también en el portable y en instalaciones «solo para mí», que no
  pueden agregar la regla solas— y, si falta o está a medias, te lo dice con **un botón que la agrega
  pidiendo permiso de administrador una sola vez**. Si Windows trata tu red como **Pública** (donde
  esa regla no aplica), te lo dice y ofrece marcarla como privada o te da la ruta exacta en
  Configuración. Si hay una regla que **bloquea** la app, te dice dónde está y cómo quitarla: la app
  nunca borra reglas que no creó. Y si no pudo comprobar nada, no inventa un diagnóstico.
- **Los mensajes a Codex y Kimi ya no se apilan sobre un prompt trabado.** Estos agentes no confirman
  que el Enter llegó, y la cola los daba por entregados igual: si el primer Enter se perdía, el texto
  quedaba en el prompt y se seguían escribiendo mensajes encima. Ahora la entrega **espera** a ver que
  el texto se consumió (hasta 6 segundos), no escribe el siguiente mientras tanto, y si pasa tres veces
  seguidas con el mismo agente muestra la alerta de terminal trabada. Por qué a veces se pierde el
  primer Enter sigue sin causa confirmada.
- **Cada equipo emparejado muestra si de verdad se puede hablar con él, y si no, por qué.** El punto
  verde solo medía si llegaban anuncios, así que un equipo al que **no** se le podía mandar nada se veía
  igual que uno que funcionaba. Ahora distingue «se escucha» de «se habla», y cuando algo lo impide
  nombra la causa real (comunicación entre equipos apagada en esta máquina, parada de emergencia, o el
  otro equipo sin consentimiento), porque cada una se arregla distinto.
- **Emparejar por dirección acepta IPv6 con zona**, como `[fe80::1%eth0]:53318`.
- **Actualizaciones: la configuración ya no promete lo que no hace.** Las actualizaciones automáticas
  están apagadas en esta versión, pero Configuración decía que se buscaban «cada 6 horas» y el botón no
  hacía nada. Ahora dice que se actualiza a mano (con [`docs/UPDATING.md`](docs/UPDATING.md)), el botón
  está deshabilitado con el motivo, y si algo se rechaza lo muestra. El botón de descarga ya no puede
  abrir las publicaciones del proyecto original.
- **Los archivos de Windows se llaman `MSPC-<versión>-…`**, igual que el de Linux.
- **Mejoras internas de robustez.** Más verificaciones automáticas del proyecto se derivan del código
  en lugar de listas escritas a mano, y las que recortan partes del programa para probarlas ya no se
  rompen cuando aparece una pieza nueva.

**English.** Everything since 0.4.658 (`36e40c37`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Turning cross-team work off and on no longer blanks the app — really, this time.** 0.4.658 said
  this was fixed and **it was not**: on Windows, turning cross-team work off and back on still turned
  the window black (React error #300). The cause was a piece of team-list state declared **after** an
  early `return`, so React counted a different number of hooks from one render to the next. It moved,
  and a test now walks your exact path — on, off, on — on the same component, with another that
  forbids a hook below a `return`.
- **Paired machines no longer turn "disconnected" after a few minutes.** A paired team's presence was
  computed from a time **written only at pairing** and never refreshed, so after 90 seconds every
  paired team read disconnected, on every platform, while its announcements kept arriving every 30
  seconds. Each announcement from a paired team now refreshes its presence (in memory; on disk only
  the address is saved, and only when it changed).
- **Windows: the Firewall no longer leaves cross-team work deaf without telling you.** When it installs
  **for all users**, the installer adds the inbound rule it needs (UDP for discovery, TCP for pairing
  and sending, on the teams port, private and work networks only) and removes it on uninstall. Every
  time cross-team work starts on Windows, the app **checks** that this traffic is really allowed — also
  for the portable build and "only for me" installs, which cannot add the rule themselves — and if it
  is missing or half there, says so with **one button that adds it, asking for administrator
  permission once**. If Windows treats your network as **Public** (where that rule does not apply), it
  says so and offers to mark it private, or gives the exact Settings path. If a rule **blocks** the
  app, it tells you where it is and how to remove it: the app never deletes rules it did not create.
  And when it could not check anything, it does not invent a diagnosis.
- **Messages to Codex and Kimi no longer pile up on a stuck prompt.** These agents do not confirm
  that Enter arrived, and the queue counted them as delivered anyway: if the first Enter was lost, the
  text sat on the prompt and more messages were typed on top of it. Delivery now **waits** to see the
  text consumed (up to 6 seconds), does not type the next one meanwhile, and three misses in a row for
  the same agent raise the stuck-terminal alert. Why the first Enter is sometimes lost is still
  unconfirmed.
- **Each paired team shows whether you can actually talk to it, and if not, why.** The green dot only
  measured whether announcements arrived, so a team you could **not** send anything to looked just
  like one that worked. It now tells "heard" from "talking", and when something is in the way it names
  the real cause (team communication off on this machine, emergency stop, or the other team has not
  consented), because each one is fixed differently.
- **Pairing by address accepts IPv6 with a zone**, like `[fe80::1%eth0]:53318`.
- **Updates: Settings no longer promises what it does not do.** Automatic updates are off in this
  build, yet Settings said it checked "every 6 hours" and the button did nothing. It now says updates
  are manual (see [`docs/UPDATING.md`](docs/UPDATING.md)), the button is disabled with the reason, and
  a refusal is shown. The download button can no longer open the original project's releases.
- **Windows files are named `MSPC-<version>-…`**, like the Linux one.
- **Internal robustness improvements.** More of the project's automatic checks are derived from the
  code rather than hand-written lists, and the ones that cut out pieces of the program to test them no
  longer break when a new piece appears.

## [0.4.658] — 2026-09-27

**Español.** Todo lo que llegó desde la 0.4.657 (`4e8ea50a`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Desactivar el trabajo entre equipos ya no te deja la app en negro.** Al apagar el
  descubrimiento entre equipos, **toda la ventana se ponía en negro** y no había forma de volver sin
  reiniciar. Lo que lo volvía fatal no era el interruptor en sí: la interfaz **no tenía red de contención**, así
  que cualquier error en cualquier parte se llevaba puesta la pantalla completa en lugar de quedar
  contenido donde ocurrió. Ahora la tiene: si algo falla sin arreglo posible, ves **una pantalla que
  te dice qué se rompió** —con el detalle listo para copiar si lo vas a reportar— y un botón para
  **recargar**, en lugar de un rectángulo negro. Y ese apagado en particular quedó **medido**: los
  tres paneles de equipos que eran sospechosos no fallan en las pruebas automáticas de hoy, ni cuando
  el backend contesta más
  lento que la interfaz y quedan datos viejos a mitad de camino.
- **Ahora podés emparejar con otra máquina escribiendo su IP.** Hasta ahora el único camino era el
  descubrimiento automático, y en muchas redes **no funciona**: las de invitados, las que tienen
  «aislamiento de clientes» y muchos routers domésticos **filtran multicast**, así que la otra
  máquina simplemente nunca aparecía. Ahora hay un campo de **dirección y puerto** que conecta
  **directo por TCP** —no necesita descubrimiento de ninguno de los dos lados— con validación y
  errores que te dicen qué pasó (**conexión rechazada**, **sin respuesta antes del tiempo límite**,
  **dirección inalcanzable**) en lugar de un fallo genérico. Y el formulario **está disponible
  aunque el descubrimiento esté apagado**: el camino manual dejó de esconderse detrás del
  interruptor que justamente no te servía.
- **Cuando el descubrimiento no encuentra a nadie, el panel ahora te dice por qué.** Antes no
  mostraba nada, así que no había forma de saber si faltaba un permiso, un puerto o la red entera.
  Ahora **enumera las causas reales** —que el descubrimiento tiene que estar encendido en **las dos**
  máquinas, que tienen que estar en la misma red y subred, que el firewall tiene que permitir UDP y
  TCP en el puerto, que el multicast puede estar filtrado— y además te muestra **en qué interfaces
  se está anunciando**, o te avisa cuando **ninguna** era elegible.
- **La X de cada ventana de agente ahora abre un menú en vez de decidir por vos.** Antes había dos
  controles separados y era fácil borrar un agente cuando lo único que querías era cerrarle la
  ventana. Ahora hay **una sola X**, y al tocarla aparece un submenú con **cerrar** y **borrar** como
  opciones distintas: la que destruye trabajo dejó de estar a un clic de la que no destruye nada.
- **Las ventanas de agente y la consola aprovechan mejor la pantalla.** Se fueron las franjas vacías
  de arriba y de abajo, la terminal quedó anclada donde corresponde y la barra naranja ya no ocupa
  lugar en las ventanas donde no hacía falta. Con varios agentes abiertos se ve bastante más de cada
  uno.
- **El botón Stop de un agente ya no se queda colgado en «Stopping…».** Si la llamada fallaba, el
  botón quedaba deshabilitado para siempre y había que recargar. Ahora **te muestra el error y te
  deja reintentar** sin perder la vista.
- **El aviso de «Preguntame» no se pierde ni aparece de la nada.** Un aviso pendiente **sobrevive**
  al cierre de la app, y un intento hecho en otra instalación ya no hace aparecer un aviso que acá
  nunca ocurrió.
- **Al elegir orquestador, la app te dice cuáles motores no pueden informar cuánto contexto les
  queda.** Varios motores elegibles no tienen de dónde sacar ese número; antes se los ofrecía sin
  aclararlo. Ahora **esos motores ya no se ofrecen como orquestador**: la lista los muestra aparte,
  **dice por qué** y los deja disponibles para **contratar trabajadores**.
- **Menos carga en segundo plano y menos ruido en disco.** Si el sistema ya tiene una versión de Node
  compatible, la app la usa en lugar de levantar la suya, y el repositorio interno que mantiene dejó
  de crecer sin control (un archivo de registro que se versionaba por error ya no se versiona, y los
  bloqueos internos fallan cerrado en vez de quedarse tomados). No cambian lo que ves: la máquina
  respira mejor mientras trabajás.
- **Mejoras internas de robustez.** Varias verificaciones automáticas del proyecto ahora describen el
  código en lugar de repetir una lista escrita a mano, así que dejan de quedar viejas en silencio
  cuando el producto cambia.

**English.** Everything since 0.4.657 (`4e8ea50a`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Turning cross-team work off no longer leaves the app black.** Switching cross-team discovery off
  **blanked the entire window**, with no way back except a restart. What made it fatal was not the toggle
  itself: the interface had **no containment net**, so an error anywhere took the whole screen down
  instead of staying where it happened. Now it has one: if something fails beyond recovery you get
  **a screen that tells you what broke** — with the detail ready to copy if you are reporting it —
  and a **Reload** button, instead of a black rectangle. And that specific switch-off is now
  **measured**: the three team panels that were the suspects do not fail in today's automated tests, not
  even when the backend answers slower than the interface and stale values are left mid-flight.
- **You can now pair with another machine by typing its IP.** Until now the only way in was
  automatic discovery, and on many networks that simply **does not work**: guest networks, networks
  with “client isolation” and plenty of home routers **filter multicast**, so the other machine
  never showed up at all. There is now an **address and port** field that connects **straight over
  TCP** — needing discovery on neither side — with validation and errors that tell you what happened
  (**connection refused**, **no answer before the timeout**, **address unreachable**) instead of a
  generic failure. And the form **is available even when discovery is off**: the manual path stopped
  hiding behind the very switch that was not working for you.
- **When discovery finds nobody, the panel now tells you why.** It used to render nothing, so there
  was no way to tell whether a permission, a port, or the whole network was the problem. It now
  **lists the real causes** — discovery has to be on **both** machines, they have to be on the same
  network and subnet, the firewall has to allow UDP and TCP on the port, multicast may be filtered —
  and it shows you **which interfaces it is announcing on**, or says when **none** was eligible.
- **Each agent window's X now opens a menu instead of deciding for you.** There used to be two
  separate controls, and it was easy to delete an agent when all you wanted was to close its window.
  Now there is **one X**, and tapping it opens a submenu with **close** and **delete** as distinct
  choices: the action that destroys work is no longer one click from the one that destroys nothing.
- **Agent windows and the console use the screen better.** The empty strips at the top and bottom are
  gone, the terminal is anchored where it belongs, and the orange bar no longer takes up room in the
  windows that did not need it. With several agents open you see noticeably more of each one.
- **An agent's Stop button no longer hangs on “Stopping…”.** If the call failed, the button stayed
  disabled forever and you had to reload. It now **shows you the error and lets you retry** without
  losing your place.
- **The “Ask me” notice is neither lost nor invented.** A pending notice **survives** the app
  closing, and an attempt made on another installation no longer raises a notice for something that
  never happened here.
- **When you pick an orchestrator, the app tells you which engines cannot report how much context is
  left.** Several eligible engines have nowhere to read that number from; they used to be offered
  without saying so. Now **those engines are no longer offered as orchestrator**: the list shows them
  apart, **says why**, and keeps them available for **hiring workers**.
- **Less background load and less disk churn.** When the system already has a compatible Node, the app
  uses it instead of starting its own, and the internal repository it maintains stopped growing
  without bound (a log file that was being versioned by mistake no longer is, and internal locks fail
  closed rather than staying held). None of this changes what you see: the machine simply breathes
  easier while you work.
- **Internal robustness improvements.** Several of the project's automatic checks now describe the
  code instead of repeating a hand-written list, so they stop going quietly stale when the product
  moves.

## [0.4.657] — 2026-09-26

**Español.** Todo lo que llegó desde la 0.4.656 (`fb45e53e`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Los agentes dejan de quedarse esperando horas con un comando escrito en la terminal sin
  enviarse.** El standup automático y su `/compact`, y el primer `/remote-control` que la app le
  manda a Michael al arrancar, **quedaban tipeados en el prompt sin que nadie los enviara**: el
  agente figuraba como *no acepta trabajo* hasta que una persona apretaba Enter a mano. Pasaba cada
  vez más seguido — el 25 de septiembre costó unas 30 horas de Michael, y el 26 unas 4 más.
  **Qué pasaba.** La app escribe el texto, espera 140 ms y manda un Enter. Ese Enter **no siempre
  entra**: medido en el registro de esta instalación, el primer Enter falla entre el **20 % y el
  30 %** de las veces (897 de 4441 entregas necesitaron más de uno). Para el texto normal la app ya
  se daba cuenta y reintentaba el Enter — y así rescató 388 entregas. Para un **comando que empieza
  con `/`** no lo hacía **a propósito**: un Enter repetido podría elegir una opción en el menú que
  esos comandos abren. El problema es que apagar el reintento apagó también lo único que podía
  darse cuenta, así que el comando se anotaba como entregado sin que nadie hubiera mirado si salió.
  **Por qué se convertía en horas y no en un reintento.** Un `/compact` que no se envió **no gasta
  contexto**, y la app decide compactar comparando ese número. Al anotarlo como hecho, se quedaba
  con "ya compacté en N", y como N no se podía mover sin que el agente tomara un turno, **no volvía
  a intentarlo nunca**. Encima, el texto ahí parado hacía que la app se negara a escribir cualquier
  otra cosa en ese prompt — incluidos los avisos de mensajes nuevos.
  **Qué cambia.** Ahora la app **espera a ver el comando dibujado en la terminal** antes de mandar
  el Enter (de paso, así el Enter no puede leerse junto con el texto, que es lo que lo hacía
  fallar), y después **confirma que el comando se fue del prompt**. Si sigue ahí, manda el Enter
  otra vez — **nunca vuelve a escribir el texto** — y si no puede confirmar nada, **lo dice** en vez
  de dar el comando por entregado. Y la marca de "ya compacté" ahora se escribe **sólo** cuando el
  comando realmente se envió, así que una compactación perdida se vuelve a intentar en el ciclo
  siguiente en lugar de quedar cancelada para siempre.
  **Por qué tardó en aparecer.** En el registro, "lo escribí" y "se envió" eran **la misma línea**:
  el fallo quedaba anotado como un éxito. Cuando la app se rendía después de seis intentos
  bloqueados sí se abría una tarjeta para avisarle a la persona — eso funcionaba —, pero **nada
  actuaba sobre ese aviso**, así que el desbloqueo seguía siendo el Enter a mano. Además, ahora
  cuando un comando bloquea el prompt el registro **dice cuál**, que antes no se sabía.
- **Sigue el trabajo de la segunda cuenta de Claude, ahora en skills y en el uso.** La 0.4.656
  arregló que a esos agentes no se les perdiera la conversación; esta versión sigue con dos cosas
  que se veían mal por el mismo motivo — la app miraba la carpeta de la cuenta predeterminada en
  vez de la del agente. **Skills:** las que instalaste bajo un perfil que no es el predeterminado
  **ya aparecen en la lista** y se pueden desinstalar desde ahí; antes la pantalla las ignoraba y
  parecía que no existían. Cuando dos perfiles traen una skill con el mismo nombre, la lista dice
  **cuál gana y a cuál le está tapando el lugar**, en vez de mostrar una sola sin explicar nada.
  **Uso:** el cálculo de consumo leía el historial de la cuenta predeterminada, así que a un agente
  de otra cuenta le mostraba números que no eran los suyos.
- **La capa de equipos deja de dar una causa inventada cuando una consulta nunca llegó a correr.**
  Varias piezas del enlace entre instancias (armado de paquetes, resolución de ramas de resultado,
  el ruteo) trataban "no pude averiguarlo" como si fuera una respuesta concreta: decían *falta la
  base* o *la rama está en conflicto* cuando en realidad la consulta a git **no se ejecutó**. Ahora
  ese caso tiene su propio nombre — *indeterminable* — y se reporta como lo que es, de modo que un
  problema de entorno no se disfraza de problema del repositorio. En el mismo lote entra una mejora
  de eficiencia del router (menos lecturas de disco por vuelta, sin cambiar lo que garantiza) y la
  eliminación de un camino de medición de uso que ya no se usaba.
- **Un mensaje a un agente que no existe ya no se pierde en silencio.** Cuando un agente mandaba un
  mensaje a un id que no está en el piso, **sólo se enteraba el orquestador**: el que lo había
  mandado seguía creyendo que salió, y el pedido se perdía sin que nadie lo dijera. Ahora se le avisa
  al **remitente**, con su mensaje original, y si el nombre corto coincide con **exactamente un**
  agente activo el aviso lo propone **como pregunta** (*¿querías decir X?*) en vez de afirmarlo. Los
  archivados no se sugieren nunca: volver a mandarle a uno no habría llegado tampoco.

**English.** Everything since 0.4.656 (`fb45e53e`). How to update another installation:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Agents no longer sit for hours with a command typed into the terminal and never sent.** The
  automatic standup and its `/compact`, and the first `/remote-control` the app sends Michael at
  startup, **were left typed on the prompt with nobody submitting them**: the agent showed as *not
  accepting work* until a person pressed Enter by hand. It was happening more and more often —
  about 30 hours of Michael on 25 September, and about 4 more on the 26th.
  **What was happening.** The app writes the text, waits 140 ms and sends one Enter. That Enter
  **does not always land**: measured in this installation's own log, the first Enter fails **20 % to
  30 %** of the time (897 of 4441 deliveries needed more than one). For ordinary text the app
  already noticed and retried the Enter — that rescued 388 deliveries. For a command starting with
  `/` it **deliberately did not**: a repeated Enter could pick an item in the menu those commands
  open. But switching off the retry also switched off the only thing that could notice, so the
  command was recorded as delivered without anyone checking whether it went in.
  **Why it became hours instead of a retry.** A `/compact` that was never sent **uses no context**,
  and the app decides when to compact by comparing that number. Having recorded it as done, it kept
  "already compacted at N" — and since N could not move without the agent taking a turn, **it never
  tried again**. On top of that, the text sitting there made the app refuse to write anything else
  into that prompt, including new-message notices.
  **What changes.** The app now **waits until it can see the command drawn in the terminal** before
  sending the Enter (which also stops the Enter being read together with the text, the thing that
  made it fail), and then **confirms the command left the prompt**. If it is still there, it sends
  the Enter again — **it never retypes the text** — and if it cannot confirm anything, it **says
  so** instead of calling the command delivered. The "already compacted" mark is now written
  **only** when the command really was submitted, so a lost compaction is retried on the next cycle
  instead of being cancelled for good.
  **Why it took so long to surface.** In the log, "I typed it" and "it was submitted" were **the
  same line**: the failure was recorded as a success. When the app gave up after six blocked
  attempts it did open a card to tell the human — that part worked — but **nothing acted on that
  card**, so unblocking still meant a manual Enter. Also, when a command now blocks the prompt, the
  log **says which one**, which it previously did not.
- **The second-Claude-account work continues, now in skills and usage.** 0.4.656 stopped those
  agents losing their conversation; this version continues with two more things that looked wrong
  for the same reason — the app read the default account's folder instead of the agent's own.
  **Skills:** ones installed under a non-default profile **now appear in the list** and can be
  uninstalled from there; the screen used to ignore them, so they looked absent. When two profiles
  carry a skill of the same name, the list says **which one wins and which it is shadowing**,
  instead of showing one with no explanation. **Usage:** the consumption figures read the default
  account's history, so an agent on another account was shown numbers that were not its own.
- **The teams layer stops inventing a cause when a query never ran.** Several parts of the
  instance-to-instance link (bundle assembly, result-branch resolution, routing) treated "I could
  not find out" as a concrete answer: they said *the base is missing* or *the branch conflicts*
  when in fact the git call **never executed**. That case now has its own name —
  *undeterminable* — and is reported as itself, so an environment problem no longer disguises
  itself as a repository problem. The same batch includes a router efficiency improvement (fewer
  disk reads per pass, with its guarantees unchanged) and the removal of a usage-measurement path
  that was no longer used.
- **A message to an agent that does not exist no longer disappears quietly.** When an agent sent to
  an id that is not on the floor, **only the orchestrator was told**: the sender went on believing it
  had gone out, and the request was lost with nobody saying so. Now the **sender** is told, with its
  original message, and when the short name matches **exactly one** active agent the note offers it
  **as a question** (*did you mean X?*) rather than asserting it. Archived agents are never
  suggested: resending to one would not have arrived either.

## [0.4.656] — 2026-09-26

**Español.** Todo lo que llegó desde la 0.4.655 (`fb5ad8e`). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Los agentes de una segunda cuenta de Claude dejan de arrancar en blanco.** Si a un agente le
  asignaste una cuenta que no es la predeterminada, **cada arranque de la app le abría una sesión
  nueva y dejaba atrás su conversación anterior** — desde el 17 de septiembre, en la 0.4.651, .652,
  .653, .654 y .655. La app guardaba el historial en la carpeta de *esa* cuenta y lo buscaba en la de
  la predeterminada, así que no encontraba nada y empezaba de cero. **Desde esta versión busca donde
  corresponde**, y si no encuentra el historial **lo dice en voz alta** en vez de arrancar en silencio
  como si no hubiera ninguno. Lo mismo vale para el campo de carpeta que se auto-completa en *Agregar
  agente*: si pegás un identificador de sesión de otra cuenta, ahora la busca en todas.
  **Las conversaciones anteriores no se reanudan solas, pero no están perdidas — y conviene rescatarlas
  pronto.** La app recuerda **una sola** sesión por agente, y cada arranque en blanco sobreescribió ese
  dato, así que ya no queda registro de cuál era el hilo viejo de cada uno. Esta app no borró nada: los
  archivos siguen en la carpeta de esa cuenta **mientras la herramienta de Claude los conserve**, y
  **ésta es la primera versión en la que reanudarlos a mano funciona de verdad**: pegás el identificador
  de la sesión vieja en *resume session* y el agente arranca ahí. Antes ni eso servía — un identificador
  escrito a mano también terminaba en una sesión nueva. **Hacelo cuanto antes:** no viven para siempre.
  **Por qué tardó cinco versiones en aparecer:** nada fallaba. "El historial no está acá" y "este agente
  todavía no tiene historial" eran la misma respuesta, así que la pérdida no tenía forma de notarse.
- **La clave de organización ya no vuelve a la pantalla, y ahora se puede quitar.** El campo de la
  clave dejó de mostrarla: se escribe una vez, se guarda, y la pantalla solamente te dice **que hay
  una puesta** sin poder leerla — así que al recargar ves el campo vacío con una leyenda que explica
  por qué, en vez de un campo vacío que parece decir que no tenés ninguna. Como emptiar el campo ya
  no la borra, **hay un botón "Quitar clave"** que sí lo hace, y aparece únicamente cuando hay una
  clave para quitar. Borrarla es un acto explícito, no un descuido: dejar el campo con espacios ya no
  cuenta como pedir que se borre.
- **Un guardado que falló deja de parecerse a uno que funcionó.** En Configuración, cuando el
  guardado se rechazaba, el mensaje de error salía **del mismo color que el de éxito** y además hacía
  desaparecer el aviso de "cambios sin guardar": las dos señales decían que todo estaba bien mientras
  nada se había escrito y todas tus ediciones seguían ahí sin guardar. Ahora el fallo se ve como un
  fallo, se anuncia para quien usa lector de pantalla, y el aviso de cambios pendientes se queda
  donde tiene que estar. Además, **el mensaje de éxito ya no se lleva por delante al de error**: el
  de éxito se desvanece solo, y si mientras se desvanecía un segundo guardado falla, el aviso del
  fallo se queda — antes lo borraba el reloj del guardado anterior.
- **Un guardado que sí funcionó ya no puede reportarse como fallido.** Después de escribir la
  configuración en disco, la app hace todavía algunas cosas (registro de uso, arranque del piso de
  agentes). Si alguna de ellas fallaba, el error salía como si hubiera fallado **el guardado**, que ya
  se había hecho bien. Ahora, una vez que los bytes están en disco, eso se te confirma siempre; lo que
  falle después se anota en el registro sin mentirte sobre lo que quedó guardado.
- **Un campo de Motores de IA ya no se queda mostrando algo distinto de lo guardado.** La URL local y
  el modelo por defecto se guardan sin los espacios de los extremos. Si escribías `  x  ` y salías
  del campo, se guardaba `x` y **la pantalla seguía mostrando `  x  ` para siempre, sin avisar**.
  Ahora el campo se acomoda a lo que realmente quedó guardado.

- **Una integración guardada con una forma inválida ya no puede voltear la app.** Si en la
  configuración quedó una integración mal formada — editando el archivo a mano, o por un arrastre de
  una versión vieja — leerla, agregar otra o quitar una podía tirar la aplicación. La 0.4.655 ya había
  tapado los dos lugares donde eso *se había visto*; ahora el filtro está en **la única puerta por la
  que pasan los cinco lectores**, así que no queda un sexto lugar por descubrir. No es un problema de
  arranque: hace falta un archivo editado a mano y además una acción tuya.

- **Herramientas internas, sin efecto visible para vos:** un comentario en el traspaso de trabajo
  entre máquinas afirmaba lo contrario de lo que pasa (y la misma frase equivocada estaba en dos
  lugares, cada uno leyéndose como confirmación del otro) — lo que un rechazo retiene es la
  *referencia*, no los objetos, y eso ahora lo fija una prueba en vez de una frase; y una protección
  contra que la rama se mueva en medio de un empaquetado, que se podía borrar sin que nada se pusiera
  rojo, quedó con su propia prueba. Y tres redes de pruebas que se habían quedado cortas se
  endurecieron: la que audita qué partes de la configuración se limpian antes de llegar a la pantalla,
  la que cubre los identificadores que no se aceptan en una ruta, y la que verifica que un detector
  realmente detecta lo que dice.

**English.** Everything that landed since 0.4.655 (`fb5ad8e`). How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Agents on a second Claude account stop starting blank.** If you assigned an agent a non-default
  account, **every app start opened a fresh session and left its previous conversation behind** —
  since September 17th, through 0.4.651, .652, .653, .654 and .655. The app wrote the history into
  *that* account's folder and looked for it in the default one, found nothing, and began from
  scratch. **From this version it looks in the right place**, and when it cannot find the history it
  **says so out loud** instead of starting over in silence. The same goes for the folder field that
  auto-fills in *Add agent*: paste a session id belonging to another account and it now searches
  across all of them.
  **Earlier conversations do not resume on their own, but they are not lost — and they are worth
  rescuing soon.** The app remembers **one** session per agent, and every blank start overwrote that
  record, so there is no longer a note of which old thread belonged to which agent. This app deleted
  nothing: the files are still in that account's folder **for as long as the Claude tool keeps them**,
  and **this is the first version in which resuming them by hand actually works**: paste the old session
  id into *resume session* and the agent starts there. Before, not even that worked — an id typed by
  hand also ended up in a fresh session. **Do it sooner rather than later:** they do not live forever.
  **Why it took five releases to surface:** nothing errored. "The history is not here" and "this agent
  has no history yet" were the same answer, so the loss had no shape.
- **The organisation key no longer comes back to the screen, and can now be removed.** The key field
  stopped showing it: you type it once, it is saved, and the screen only tells you **that one is set**
  without being able to read it — so after a reload you see an empty field with a line explaining why,
  rather than an empty field that looks like you have none. Since emptying the field no longer deletes
  it, **there is a "Remove key" button** that does, and it appears only when there is a key to remove.
  Deleting is an explicit act, not a slip: leaving the field full of spaces no longer counts as asking
  for it to be erased.
- **A failed save stops looking like one that worked.** In Settings, when a save was refused, the
  error came out **in the same colour as success** and also hid the "unsaved changes" hint: both
  signals said everything was fine while nothing had been written and every edit was still staged.
  A failure now looks like a failure, is announced to screen readers, and the pending-changes hint
  stays where it belongs. On top of that, **the success message no longer runs over the error one**:
  success fades on its own, and if a second save fails while it is fading, the failure notice stays —
  it used to be erased by the previous save's timer.
- **A save that did work can no longer be reported as failed.** After writing the configuration to
  disk the app still does a few things (usage logging, starting the agent floor). If one of those
  failed, the error surfaced as though **the save** had failed, when it had already succeeded. Once
  the bytes are on disk that is now always confirmed to you; whatever fails afterwards is logged
  without lying to you about what was saved.
- **An AI Engines field no longer keeps showing something other than what was saved.** The local URL
  and the default model are stored without surrounding spaces. Typing `  x  ` and leaving the field
  stored `x` while **the screen kept showing `  x  ` for good, with no warning**. The field now
  settles on what was actually saved.

- **A stored integration with an invalid shape can no longer take the app down.** If a malformed
  integration ended up in your configuration — from hand-editing the file, or carried over from an
  older version — reading it, adding another or removing one could crash the app. 0.4.655 already
  covered the two places where that had *been seen*; the filter now sits at **the single door all five
  readers come through**, so there is no sixth place left to discover. This is not a start-up problem:
  it takes a hand-edited file and an action of yours as well.

- **Internal tooling, with no effect you can see:** a comment in the machine-to-machine handoff
  asserted the opposite of what happens (and the same wrong sentence sat in two places, each reading
  as corroboration of the other) — what a refusal withholds is the *ref*, not the objects, and that is
  now pinned by a test rather than by a sentence; and a guard against the branch moving mid-bundle,
  which could be deleted without anything turning red, got a test of its own. Three test nets that had
  fallen short were also tightened: the one auditing which parts of the configuration are scrubbed
  before reaching the screen, the one covering identifiers a path must refuse, and the one checking
  that a detector really detects what it claims.

- **Los agentes que corren en una segunda cuenta de Claude vuelven a retomar su sesión.** Si a un
  agente le asignaste una cuenta distinta de la predeterminada, la app guardaba bien su historial
  pero lo buscaba en la carpeta de la cuenta *predeterminada*, no en la suya. No lo encontraba nunca,
  así que en **cada arranque** ese agente empezaba una sesión **nueva** y perdía todo lo hablado —
  sin un solo mensaje de error, porque "no está" y "todavía no tiene nada" eran la misma respuesta.
  Venía pasando desde el 17/09 en las versiones 0.4.651 a 0.4.655. Ahora se busca en la carpeta de
  **la cuenta con la que ese agente realmente arranca**.
- **Y cuando aun así no aparece, la app lo dice.** Antes el único caso que avisaba era el de un id de
  sesión tecleado a mano; el camino normal —el que toma cada agente en cada arranque— se caía a
  sesión nueva **en silencio**. Ahora queda un aviso en el log **nombrando las carpetas donde buscó**,
  que es lo que convierte un "no lo encontré" en algo que se puede arreglar.

## [0.4.655] — 2026-09-24

**Español.** Todo lo que llegó desde la 0.4.654 (d262407). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Ningún secreto vuelve a cruzar hacia la interfaz.** La configuración que la app le entrega a su
  propia pantalla ya no lleva los valores de tus credenciales — token de Slack, secreto de webhook,
  claves de proveedores y tres campos más. La pantalla sigue mostrando si algo *está puesto o no*,
  porque eso es lo que necesitás para operar, pero el valor ya no viaja. **Omitir no es borrar:**
  guardar desde una pantalla que nunca vio el secreto lo deja intacto en disco, así que ajustar
  cualquier otra cosa no te vacía una credencial por el costado. Cuatro rondas de revisión, porque
  las primeras dos puertas que cerramos no eran todas las que había.
- **Lo que mandás a mano a otra máquina se revisa por CONTENIDO, no por el nombre del archivo.** Un
  archivo que contiene una clave se rechaza aunque se llame `notas.txt`; el scanner mira la forma de
  lo que hay adentro. Y si una transferencia repite un pedazo con bytes distintos en la misma
  posición, eso ya no se acepta en silencio como "repetido": es corrupción y se trata como tal.
- **El tema de la terminal deja de mentir cuando no se pudo guardar.** Cambiar el tema escribe también
  la paleta con la que arrancan los agentes nuevos. Si esa escritura se rechaza, antes no pasaba
  absolutamente nada y el siguiente agente arrancaba con los colores viejos sin decirlo. Ahora la app
  **relee** qué quedó guardado y te dice con cuál van a arrancar — o te dice que no pudo averiguarlo,
  que es una respuesta distinta de "quedó el de antes" y te manda a otro lado.
- **Los campos de Motores de IA ya no muestran un valor que no se guardó.** La URL local y el modelo
  por defecto de cada motor se guardaban tragándose el error: el campo quedaba mostrando lo que
  escribiste aunque nunca hubiera llegado al disco, para siempre y sin avisar. Ahora, si el guardado
  se rechaza, **el campo vuelve al valor que está realmente almacenado y te explica por qué**. Si no
  hay nada almacenado, lo dice así — que aplica el valor por defecto — en vez de confundirlo con "no
  se pudo leer".
- **Dos cambios rápidos en el mismo campo ya no se pisan.** Si editás dos veces seguidas, la respuesta
  del intento viejo ya no puede repintar la pantalla por encima del nuevo: sólo se atiende la
  respuesta a lo último que pediste. Sin eso, la pantalla y el disco podían quedar diciendo cosas
  distintas sin ningún aviso.
- **Una tarjeta delegada ya no puede llevarse trabajo que no es suyo.** Lo que se empaqueta para la
  otra máquina queda atado a ESA tarjeta, en vez de mandar lo que estuviera en la cabeza del repo en
  ese momento. Cierra un riesgo que la 0.4.654 ya había declarado por escrito.
- **La hora de llegada de un mensaje entre agentes ya no la declara quien lo manda.** El piso la
  sella sobre el ejemplar entregado, en el momento de entregarlo, y esa marca pisa cualquier valor que
  el emisor hubiera puesto. La hora de *creación* sigue siendo del emisor; la de *llegada* es una
  medición que el emisor no puede hacer. Un mensaje viejo que no la tiene se lee como **desconocida**
  en vez de rellenarse con una hora que nadie midió.

- **Herramientas internas, sin efecto visible para vos:** la infraestructura de pruebas dejó de
  repetir a mano la lista de lo que cada pantalla importa (una sola tabla, y una prueba que falla en
  el momento en que se queda corta), la firma de las respuestas entre máquinas se mide por lo que
  realmente lleva en la mano al momento de firmar, y el enrutador del piso dejó de auto-commitear
  archivos de herramientas que no le correspondían.

**Arreglos posteriores al corte**, incluidos en este mismo 0.4.655: un paquete armado en el commit
del corte NO los tiene, así que el número de versión solo no alcanza para saber si están.

- **La app volvía a arrancar, pero con una configuración de verdad se quedaba en la nada.** El
  cambio de arriba (que la pantalla ya no recibe los valores de tus credenciales) dejó una pantalla
  leyendo una de esas claves *por valor*, y con cualquier configuración real la interfaz se caía al
  arrancar: los agentes no volvían y la actualización se revertía sola. La instalación limpia no lo
  mostraba porque justamente no tiene esa sección configurada (t-825).
- **Un campo del archivo de configuración con la forma equivocada ya no impide arrancar.** Si algo
  quedó guardado como un objeto donde iba una lista — una edición a mano, un escritor más viejo — la
  app lo trata como vacío y sigue, en vez de morirse antes de dibujar nada. Nadie te reescribe el
  archivo: sigue en disco tal cual estaba (t-821).
- **El identificador de un mensaje entre agentes se valida como lo que es: un nombre de archivo.**
  Un id con `..` o con saltos de línea podía escribir fuera del buzón del destinatario o ensuciar el
  registro del enrutador; ahora se rechaza. Y si dos mensajes distintos reclaman el mismo id, ya no
  se pisan en silencio: se guardan los dos y queda anotado. Un archivo suelto que no se puede leer se
  aparta con el motivo y el barrido sigue con el resto, en vez de frenarse ahí (t-732).

**Pendientes declarados**, para que no se lean como olvidos: la pantalla de Ajustes todavía no
distingue, después de un guardado fallido, qué valores quedaron persistidos y cuáles siguen sólo
escritos en el formulario (t-815); el detector de guardas de texto de todo el repo no reconoce una de
las formas de listar directorios y puede dejar una guarda sin registrar (t-816); y el corredor de
suites nombra como dueño del lock a un proceso que pudo haber muerto, porque lee el archivo sin
comprobar que el pid siga vivo (t-817).

**English.** Everything that landed since 0.4.654 (d262407). How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **No secret crosses over to the interface any more.** The configuration the app hands its own
  screen no longer carries your credential values — Slack token, webhook secret, provider keys and
  three more fields. The screen still shows whether something *is set*, because that is what you need
  in order to operate, but the value no longer travels. **Omitting is not clearing:** saving from a
  screen that never saw the secret leaves it untouched on disk, so changing anything else cannot
  empty a credential sideways. Four review rounds, because the first two doors we closed were not all
  the doors there were.
- **What you hand to another machine is checked by CONTENT, not by file name.** A file holding a key
  is refused even when it is called `notes.txt`; the scanner looks at the shape of what is inside.
  And when a transfer repeats a chunk with different bytes at the same position, that is no longer
  accepted quietly as "a repeat": it is corruption and is treated as such.
- **The terminal theme stops lying when it could not be saved.** Changing the theme also writes the
  palette that newly started agents come up in. When that write was refused, absolutely nothing
  happened and the next agent started in the old colours without saying so. The app now **re-reads**
  what is actually stored and tells you which palette new agents will use — or tells you it could not
  find out, which is a different answer from "the old one is stored" and sends you somewhere else.
- **The AI Engines fields no longer show a value that was not saved.** Each engine's local base URL
  and default model were saved with the error swallowed: the box kept showing what you typed even
  when it never reached disk, permanently and silently. Now a refused save **puts the field back to
  the value that is actually stored and explains why**. If nothing is stored, it says so — the
  built-in default applies — rather than confusing that with "could not be read".
- **Two quick edits to the same field no longer overwrite each other.** Edit twice in a row and the
  answer to the older attempt can no longer repaint the screen over the newer one: only the answer to
  the last thing you asked for is used. Without that, the screen and the disk could end up saying
  different things with no warning at all.
- **A delegated card can no longer carry work that is not its own.** What gets bundled for the other
  machine is tied to THAT card, instead of shipping whatever happened to be at the head of the repo
  at that moment. This closes a risk 0.4.654 had already written down.
- **A message's arrival time between agents is no longer declared by its sender.** The floor stamps
  it on the delivered copy, at the moment of delivery, and that stamp overwrites whatever the sender
  had put there. The *created* time is still the sender's; the *arrival* time is a measurement the
  sender cannot make. An older message without one reads as **unknown** rather than being backfilled
  with a time nobody measured.

- **Internal tooling, with no visible effect for you:** the test infrastructure stopped hand-copying
  the list of what each screen imports (one table, and a test that fails the moment it falls short),
  the signature on machine-to-machine replies is measured by what it actually holds at signing time,
  and the floor's router stopped auto-committing tool files that were never its business.

**Fixes made after the cut**, included in this same 0.4.655: a package built at the cut commit does
NOT have them, so the version number alone does not tell you whether they are in.

- **The app would start again, and then go nowhere on a real configuration.** The change above — the
  screen no longer receiving your credential values — left one screen reading one of those keys *by
  value*, and on any real configuration the interface died at startup: agents did not come back and
  the update rolled itself back. A clean install did not show it precisely because it has no such
  section configured (t-825).
- **A configuration field with the wrong shape no longer stops the app from starting.** If something
  was stored as an object where a list belonged — a hand edit, an older writer — the app treats it as
  empty and carries on instead of dying before it draws anything. Nothing rewrites your file: it
  stays on disk exactly as it was (t-821).
- **A message id between agents is validated as what it is: a filename.** An id containing `..` or
  newlines could write outside the recipient's inbox or forge lines in the router's log; it is now
  refused. And when two different messages claim the same id they no longer clobber each other in
  silence: both are kept and the event is recorded. A loose file that cannot be read is set aside
  with its reason and the sweep continues with the rest, instead of stalling there (t-732).

**Declared pending**, so they do not read as oversights: after a failed save the Settings screen still
does not distinguish which values were persisted from those that are only typed into the form (t-815);
the repo-wide text-guard detector does not recognise one of the directory-listing forms and can leave
a guard unregistered (t-816); and the suite runner names a lock holder that may have died, because it
reads the holder file without checking the pid is still alive (t-817).

## [0.4.654] — 2026-09-23

**Español.** Todo lo que llegó desde la 0.4.653 (1f01f4e), 147 commits. Cómo actualizar otra
instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Dos máquinas pueden repartirse trabajo de punta a punta.** Es la función grande de esta versión y
  hasta ahora estaba a medias: ya existía el descubrimiento en la red local, pero lo que seguía no
  llegaba a ninguna parte. Ahora el camino completo funciona — **descubrir, emparejar, delegar una
  tarjeta, ejecutarla en la otra máquina, recibir la respuesta firmada con sus artefactos y converger
  el resultado**. El emparejamiento es una sola acción simétrica: las dos personas confirman, cada
  lado fija la clave de la otra, y un par que no llegó a confirmarse no habilita nada. El
  consentimiento vive en Ajustes y es lo único que lo escribe: ni el transporte, ni un mensaje de
  otro agente, ni un rol que la otra máquina se declare a sí misma pueden elevarlo.
- **Una tarjeta delegada ya no se queda "aprobada" para siempre sin decir por qué.** Aprobar arma el
  pedido, lo firma, reserva su presupuesto y lo encola; si cualquiera de esos pasos se niega, la
  pantalla ahora lo dice con el motivo en tu idioma, en vez de contestar que salió bien. Si el
  rechazo viene del tope de gasto del flujo, lo nombra así en lugar de "motivo desconocido".
- **Lo que llega de otra máquina se trata como texto ajeno.** La tarjeta remota entra **sin asignar**
  y con su contenido encerrado entre marcas que dicen que lo escribió otra máquina: el transporte
  prueba **quién** lo mandó, nunca que sea seguro obedecerlo. Quién la toma lo decide este piso, no
  la máquina que la mandó.
- **Un permiso de orquestación ya no dura para siempre.** La confirmación de rol ahora vence, queda
  atada a la ceremonia que la produjo, y cuando no sirve se rechaza **diciéndolo** — si el par corre
  una versión vieja, si venció, o si los relojes no coinciden — en lugar de fallar en silencio.
- **Tu trabajo ya no desaparece cuando un guardado falla.** Si escribir en disco falla, la app ya no
  borra lo que tenías, ni oculta el texto, ni te deja creyendo que se guardó: lo conserva y te dice
  que no se guardó. Cuatro rondas de revisión sobre este caso.
- **El tablero y el historial sobreviven a un archivo a medio escribir.** Un lector que cae justo
  mientras otro escribe ya no se toma por corrupción, y el historial dejó de poder pisar el estado
  del tablero.
- **Skills de terceros, con procedencia y consentimiento.** Un catálogo curado que nombra el
  **commit exacto**, la licencia y el origen de cada skill; se empaquetan inertes, se instalan sólo
  con el commit fijado, se verifica lo que llegó antes de escribirlo, y llegan a un agente
  únicamente si vos encendiste el interruptor. Se envía la licencia de cada obra incluida.
- **Catálogo de modelos al día:** Opus 5.5, GPT-6 Sol y GPT-6 Luna.
- **Un Codex con una tarjeta abierta ya no se queda dormido.** Se despierta al que tiene trabajo
  asignado y no sólo al que tiene mensajes, con su propio contador de uso leído de donde el motor lo
  publica; un uso que no se pudo medir ya no se informa como cero.
- **Ajustes muestra de qué build se trata** — el sha corto de git y la fecha —, porque dos builds con
  el mismo número de versión no son el mismo programa.
- **Borrar una integración guardada ahora pregunta antes.**
- **Revocar un secreto o borrar una clave ya no informa un éxito que no ocurrió**: lo decide el
  socket vivo, no lo que diga la configuración.
- **La búsqueda de texto en el hive salió del hilo principal**, así que ya no congela la ventana.
- **Una terminal trabada ahora llega a ASK ME** en vez de quedar visible sólo para la pantalla.
- **Pendiente, declarado:** **nada de esto se probó todavía en la app real** (t-699): está todo
  medido con pruebas, sockets y procesos reales, pero nadie abrió la aplicación y lo usó a mano. Y una
  limitación concreta del camino entre máquinas, que conviene saber **antes** de delegar: lo que la
  otra máquina empaqueta como resultado es **el HEAD del repositorio registrado en ese momento, y
  nada lo ata a la tarjeta que pediste** — si hay commits locales no relacionados sobre esa misma
  rama por encima de la base, viajan con el resultado. Falta la convención de una rama por tarjeta
  (t-810). Sigue abierta también la cobertura de paneles del andamiaje de pruebas (t-805). El
  emparejamiento y la ejecución remota están probados entre dos procesos de esta misma máquina, no
  entre dos computadoras separadas en una red real.

**English.** Everything that landed since 0.4.653 (1f01f4e), 147 commits. How to update another
install: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Two machines can share work end to end.** This is the big one, and until now it stopped halfway:
  discovery on the local network already worked, but nothing after it arrived anywhere. The whole
  path now runs — **discover, pair, hand over a card, execute it on the other machine, receive the
  signed response with its artifacts, and converge the result**. Pairing is a single symmetric
  action: both people confirm, each side pins the other's key, and a pair that never finished
  confirming grants nothing. Consent lives in Settings and Settings is its only writer — not the
  transport, not another agent's message, and not a role the far machine claims for itself.
- **A handed-over card no longer sits "approved" forever without saying why.** Approving builds the
  request, signs it, reserves its budget and queues it; if any of those refuses, the screen now says
  so with the reason in your language instead of reporting success. When the refusal is the
  workflow's spending cap, it is named as that rather than as "reason unknown".
- **What arrives from another machine is treated as somebody else's text.** A remote card lands
  **unassigned**, with its content fenced and labelled as written by another machine: the transport
  proves **who** sent it, never that it is safe to obey. Who picks it up is this floor's decision,
  not the sender's.
- **Permission to orchestrate no longer lasts forever.** A role confirmation now expires, is bound to
  the ceremony that produced it, and when it does not hold it is refused **out loud** — the peer runs
  an older build, it expired, or the clocks disagree — instead of failing quietly.
- **Your work no longer disappears when a save fails.** If the write to disk fails, the app no longer
  erases what you had, hides the text, or leaves you believing it saved: it keeps it and tells you it
  did not save. Four review rounds went into this one.
- **The board and its history survive a half-written file.** A reader that lands mid-write is no
  longer read as corruption, and history can no longer overwrite the board's own state.
- **Third-party skills, with provenance and consent.** A curated catalogue that names the **exact
  commit**, the licence and the origin of every skill; they ship inert, install only at the pinned
  commit, are checked on arrival before anything is written, and reach an agent only if you turned
  the switch on. The licence of every vendored work ships with it.
- **Model catalogue brought up to date:** Opus 5.5, GPT-6 Sol and GPT-6 Luna.
- **A Codex holding an open card no longer sleeps through it.** The wake reaches whoever has work
  assigned and not only whoever has mail, with its own usage read from where that engine publishes
  it; usage that could not be measured is no longer reported as zero.
- **Settings says which build this is** — the short git sha and the build date — because two builds
  carrying the same version number are not the same program.
- **Deleting a saved integration now asks first.**
- **Revoking a secret or deleting a key no longer reports a success that did not happen**: the live
  socket decides, not the configuration file.
- **Hive text search moved off the main thread**, so it no longer freezes the window.
- **A wedged terminal now reaches ASK ME** instead of being visible only to the screen.
- **Pending, declared:** **none of this has been tried in the real app yet** (t-699): it is measured
  with real tests, sockets and processes, but nobody opened the application and used it by hand. And
  one concrete limit of the machine-to-machine path, worth knowing **before** you hand work over:
  what the other machine bundles as the result is **the HEAD of the registered repository at that
  moment, and nothing binds it to the card you asked for** — unrelated local commits sitting on that
  same branch above the base travel with the result. The per-card result-branch convention is still
  missing (t-810). Panel coverage in the test harness also remains open (t-805). Pairing and remote
  execution are tested between two processes on this same machine, not between two separate computers
  on a real network.

## [0.4.653] — 2026-09-19

**Español.** Todo lo que llegó desde la 0.4.652 (6e1f58f), 13 commits. Cómo actualizar otra
instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- **El arranque ya no se congela leyendo tus transcripciones.** Para dibujar las barras de uso, la app
  leía y parseaba cada transcripción **en el hilo principal**, entera y de nuevo en cada arranque: 24
  segundos de trabajo sincrónico, la llamada más larga de 13 segundos, con la ventana quieta todo ese
  rato. Ahora cada archivo se parsea **una sola vez** y se reparte por sesión; el trabajo pasó a segundo
  plano en rebanadas acotadas, que dejan respirar al hilo principal entre una y otra; y lo ya leído se
  guarda en un caché que sobrevive al reinicio, validado por tamaño, fecha y una huella del contenido,
  así que un arranque en tibio no vuelve a abrir nada. Medido con transcripciones reales: de 24,1
  segundos de bloqueo a 0,15, y el retraso máximo del bucle de 24,1 segundos a 0,1.
- **Los agentes Kimi y Codex ya no muestran el uso de Claude.** Cuando no había número propio, se
  mostraba el de Claude como respaldo; para esos motores eso era un número ajeno, no una estimación.
- **Un Codex que no llega a arrancar ya no se archiva solo en cada arranque.** Tres agentes Codex se
  archivaban a los 99 segundos de cada inicio, y volvían a hacerlo al siguiente: el aviso encolado que
  los mataba nunca se daba por entregado, así que volvía idéntico para siempre. Ahora el intento fallido
  se cuenta **en el mensaje** y se persiste, de modo que el mensaje se descarta tras tres fallos aunque
  cada uno mate al agente y reinicie la app; y una terminal que muere dentro de los cinco minutos de
  haber nacido se trata como **arranque fallido**: queda desconectada y con la causa escrita en su
  tarjeta, en vez de archivarse como si alguien la hubiera cerrado.
- **"No hay git" ya no se le echa a una carpeta que se movió.** El mismo error del sistema aparece
  cuando falta git y cuando el repositorio fue borrado o desmontado; se decía siempre lo primero, y
  mandaba a reinstalar un git que estaba puesto.
- **El CHANGELOG vuelve a viajar en el paquete**, en todas las plataformas y no sólo en algunas.
- **Andamiaje de pruebas:** varias guardas dejaron de leer el código como texto y pasan a leerlo por su
  árbol de sintaxis, y la lista de guardas que miran todo el repositorio ahora se mide desde el código
  en vez de recordarse de memoria.
- **Pendiente, declarado:** **nada de esto se probó todavía en la app real.** Las mediciones del arranque
  son una reproducción contra transcripciones reales, no la app abierta; lo del Codex está probado
  simulando la muerte de la terminal a mitad de escritura, no con un Codex real muriéndose. Y un costo
  que conviene saber: **la primera vez que abras esta versión el caché está vacío, así que las barras de
  uso dicen "sin datos" unos 40 segundos y después se llenan de golpe**; en esa ventana los topes de
  tokens de esos agentes no se evalúan.

**English.** Everything that landed since 0.4.652 (6e1f58f), 13 commits. How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Startup no longer freezes while it reads your transcripts.** To draw the usage bars the app read and
  parsed every transcript **on the main thread**, in full, again on every launch: 24 seconds of
  synchronous work, the longest single call 13 seconds, the window still throughout. Each file is now
  parsed **once** and bucketed by session; the work moved to the background in bounded slices that let
  the main thread breathe between them; and what has been read is kept in a cache that survives a
  restart, validated by size, timestamp and a fingerprint of the contents, so a warm start opens nothing
  at all. Measured against real transcripts: 24.1 seconds of blocking down to 0.15, and peak loop lag
  from 24.1 seconds to 0.1.
- **Kimi and Codex agents no longer show Claude's usage.** With no number of their own they fell back to
  Claude's; for those engines that was somebody else's number, not an estimate.
- **A Codex that fails to start is no longer archived on every launch.** Three Codex agents archived
  themselves 99 seconds into every launch and did it again on the next one: the queued nudge that killed
  them was never acknowledged, so it came back identical forever. A failed write is now counted **on the
  message** and persisted, so it is dropped after three failures even though each one kills the agent and
  restarts the app; and a terminal that dies within five minutes of its spawn is treated as a **failed
  start** — left disconnected with the cause on its card, instead of archived as though someone had
  closed it.
- **"No git" is no longer blamed for a folder that moved.** The same system error appears when git is
  missing and when the repository has been deleted or unmounted; it always claimed the first, and sent
  people to reinstall a git they already had.
- **The CHANGELOG ships in the package again**, on every platform rather than only some.
- **Test harness:** several guards stopped reading code as text and now read its syntax tree, and the
  list of guards that scan the whole repository is measured from the source instead of remembered.
- **Pending, declared:** **none of this has been tried in the real app yet.** The startup numbers are a
  replay against real transcripts, not the app opened; the Codex work is tested by simulating the
  terminal dying mid-write, not with a real Codex dying. And one cost worth knowing: **the first time you
  open this version the cache is empty, so the usage bars read "no data" for about 40 seconds and then
  fill at once**; in that window those agents' token caps are not evaluated.

## [0.4.652] — 2026-09-18

**Español.** Todo lo que llegó desde la 0.4.651 (bde6185), 72 commits. Cómo actualizar otra
instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- **La app ya no se congela al arrancar.** Cada evento del enjambre (un mensaje, una edición de tareas,
  registrar un agente, capturar una sesión) hacía `git add -A` + commit **en el hilo principal**, con un
  corte a los 8 segundos. Un archivo grande sin seguimiento no entra en 8 segundos: git moría, no se
  guardaba nada y el siguiente intento empezaba de cero — 68 intentos, la app bloqueada el 88 % de 14
  minutos. Ahora el commit corre **fuera del hilo principal**, de a uno por vez, juntando los pedidos
  seguidos en un solo commit, y **ya no se lo mata por un reloj corto**: sólo un vigía de 5 minutos
  acota un cuelgue real, y después espera cada vez más antes de reintentar. Medido en reproducción: de
  41 segundos por escritura a 8 milisegundos.
- **Un commit largo ya no pierde su candado.** El archivo `index.lock` de un git que está trabajando no
  se borra más por ser "viejo": antes de sacarlo se comprueba que no haya ningún git vivo en el
  repositorio, y el umbral pasó a ser mayor que el vigía. Cuando no se puede comprobar, queda escrito en
  el registro que la decisión se tomó sólo por la edad.
- **Equipos (Teams).** La entrega entre equipos ahora sobrevive a un reinicio: los envíos se guardan en
  disco, se reanudan ordenados y los temporales a medio escribir se recuperan en vez de perderse. Los
  mensajes viajan con un sobre firmado y contrato de contenido, la entrada pasa por una tubería con
  guardas, y una extensión de ruteo que falle ya no puede arrastrar al núcleo. Además: los equipos ya
  emparejados no vuelven a aparecer como candidatos, un conflicto de identidad fijada se muestra en vez
  de resolverse en silencio, las conexiones vivas se cierran al apagar, y Equipos sigue visible y
  sincronizado en modo enfoque.
- **La barra lateral dice lo que hace.** MEMORIA pasa a tener un solo ítem, *memoria y grafo*, que abre
  las dos vistas. En PISO el ítem se llama *Equipo*. La consola de trabajadores se mudó a *Bandeja de
  entrada*, y *EQUIPO* pasó a ser la página de Equipos.
- **Si trabajás en Pro, abre en Pro.** La vista que se guarda al cerrar vuelve a ser la que estabas
  usando. Sólo cuenta como "onboarding terminado" el valor verdadero: un valor presente pero falso ya no
  se toma por completo.
- **Los errores de git se leen en tu idioma.** La app lee a git en inglés a propósito, para que una
  traducción no le cambie las palabras abajo mientras los interpreta; y lo que llega a la pantalla se
  traduce en la app. El texto que git escribe por su cuenta **no** se traduce: se muestra enmarcado en
  una frase en tu idioma, con las palabras de git tal cual, para que sigan sirviendo en un reporte.
- **teamlink:** los paquetes revisados quedan en cuarentena antes de una corrida aislada, los candidatos
  inseguros se rechazan antes de la revisión, y las transferencias se guardan por pedazos de tamaño
  acotado, con limpieza de los corruptos y los vencidos.
- **Andamiaje de pruebas:** las citas a código por nombre de símbolo se resuelven dentro de la clase y no
  del archivo; se revisaron las citas de todo `src/`; una prueba que no corre en Linux ahora queda
  registrada como salteada en vez de salir en silencio; y varias pruebas dejaron de aceptar como
  evidencia una aserción que nunca se ejecutó.
- **Pendiente, declarado:** **nada de esto se probó todavía en la app real.** El arreglo del
  congelamiento está medido con pruebas y con una reproducción del incidente, no abriendo la app; lo
  mismo vale para "abre en Pro", para los errores de git traducidos en pantalla, para todo lo de Equipos
  y para la cuarentena de teamlink. Se mide en el piso recién cuando esta versión esté instalada.

**English.** Everything that landed since 0.4.651 (bde6185), 72 commits. How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **The app no longer freezes on startup.** Every hive event (a message, a tasks edit, registering an
  agent, capturing a session) ran `git add -A` + commit **on the main thread**, killed at 8 seconds. A
  large untracked file does not fit in 8 seconds: git was killed, nothing was saved, and the next
  attempt started over — 68 attempts, the app blocked 88 % of 14 minutes. The commit now runs **off the
  main thread**, one at a time, coalescing a burst of requests into a single commit, and **is never
  killed on a short timer**: only a 5-minute watchdog bounds a true hang, followed by a growing wait
  before retrying. Measured on a replay: 41 seconds per write down to 8 milliseconds.
- **A long commit no longer loses its lock.** A working git's `index.lock` is no longer removed for
  being "old": before removing it, the repository is checked for a live git, and the threshold is now
  longer than the watchdog. Where that cannot be checked, the log says the decision rested on age alone.
- **Teams.** Delivery between teams now survives a restart: sends are stored on disk, resumed in order,
  and half-written temporaries are recovered instead of lost. Messages carry a signed envelope and a
  payload contract, inbound traffic goes through a guarded pipeline, and a failing routing extension can
  no longer take the core with it. Also: already-paired teams stop showing up as candidates, a pinned
  identity conflict is surfaced rather than silently resolved, live connections are torn down on stop,
  and Teams stays visible and in sync in focus mode.
- **The sidebar says what it does.** MEMORIA now holds a single item, *memoria y grafo*, that opens both
  views. On PISO the item reads *Equipo*. The workers console moved to *Bandeja de entrada*, and
  *EQUIPO* became the Teams page.
- **If you work in Pro, it opens in Pro.** The view saved on close is the one you were using again. Only
  a true value counts as "onboarding complete": a present-but-falsy value is no longer taken for done.
- **Git errors read in your language.** The app reads git in English on purpose, so a translation cannot
  change the words underneath while it parses them; what reaches the screen is translated in the app.
  Text git writes itself is **not** translated: it is framed inside a sentence in your language with
  git's own words verbatim, so they stay usable in a bug report.
- **teamlink:** reviewed packages are quarantined before an isolated run, unsafe candidates are refused
  before review, and transfers are stored as bounded chunks, with corrupt and expired ones cleaned up.
- **Test harness:** by-symbol citations now resolve within the class instead of the file; every citation
  in `src/` was re-anchored; a test that does not run on Linux is now a registered skip instead of a
  silent exit; and several tests stopped accepting an assertion that never executed as evidence.
- **Pending, declared:** **none of this has been tried in the real app yet.** The freeze fix is measured
  with tests and a replay of the incident, not by opening the app; the same holds for "opens in Pro", for
  the translated git errors on screen, for all of the Teams work, and for teamlink's quarantine. It is
  measured on the floor only once this version is installed.

## [0.4.651] — 2026-09-17

**Español.** Todo lo que llegó desde la 0.4.650 (f19ff4b), 19 commits. Cómo actualizar otra
instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Las cuentas de Codex se agregan y se quitan desde Ajustes.** Quitar una cuenta **no la borra**: la
  mueve a `~/.codex-accounts/.trash`, con fecha en el nombre, y deshacerlo es volver a mover la carpeta
  (la sesión vuelve con ella). Antes de moverla se verifica en disco que sea una carpeta real dentro de
  `~/.codex-accounts`: un enlace simbólico se rechaza y no se sigue.
- **El cuadro de mensajes del Centro de Comando ya no se corta en los bordes** y sigue
  alineado con la terminal. En pantalla completa (Pro), el zoom de la terminal y el botón para
  contraer suben a la fila de cabecera; sigue habiendo un solo control de zoom por pantalla. A anchos
  chicos el título de la cabecera se recorta en vez de pisar el botón de Bandeja de entrada.
- **El feed y los hilos dejan de saltar mientras leés.** Si bajaste en el feed del Centro de Comando, un
  mensaje nuevo arriba ya no mueve lo que estás leyendo; y en el panel de hilos de un agente, la
  conversación que leés no cambia de lugar cuando llega actividad a otra.
- **Un mensaje a un agente archivado cuya bandeja ya no existe rebota con la verdad.** Antes quedaba
  registrado como entregado y se le avisaba a quien lo mandó que estaba guardado, sin haberse escrito
  nada.
- **Andamiaje de pruebas:** dos pruebas que llevaban una copia a mano del código que verifican ahora
  importan el código real, y las citas por número de línea a `drainForStop` se comprueban.
- **Pendiente, declarado:** agregar y quitar cuentas de Codex no se probó todavía en la app real; el
  arreglo del panel de hilos y el recorte de la cabecera a ancho chico tampoco se verificaron en la app
  real; y el caso del agente archivado se mide en el piso recién cuando esta versión esté instalada.

**English.** Everything that landed since 0.4.650 (f19ff4b), 19 commits. How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Codex accounts can be added and removed from Settings.** Removing an account **does not delete it**:
  it moves to `~/.codex-accounts/.trash` with a timestamp in the name, and undoing it is moving the
  folder back (the sign-in comes back with it). Before the move, the disk is checked for a real folder
  inside `~/.codex-accounts`: a symlink is refused, never followed.
- **The Command Center composer is no longer cut off at the edges** and still lines up with the
  terminal. In Pro fullscreen, the terminal zoom and the collapse button move up to the header
  row; there is still exactly one zoom control per screen. At narrow widths the header title clips
  instead of painting over the Inbox button.
- **The feed and threads stop jumping while you read.** Scrolled down in the Command Center feed, a new
  message at the top no longer moves what you are reading; and in an agent's threads panel, the
  conversation you are reading keeps its place when another one gets activity.
- **A message to an archived agent whose inbox is gone bounces truthfully.** It used to be logged as
  delivered, and the sender was told it was preserved, while nothing had been written.
- **Test harness:** two tests that carried a hand copy of the code they check now import the real
  code, and the by-line citations of `drainForStop` are checked.
- **Pending, declared:** adding and removing Codex accounts has not yet been tried in the real app; the
  threads-panel fix and the narrow-width header clip have not been verified in the real app either; and
  the archived-agent case is measured on the floor only once this version is installed.

## [0.4.650] — 2026-09-17

**Español.** Todo lo que llegó desde la 0.4.649 (d96cb00), 32 commits. Cómo actualizar otra
instalación: [`docs/UPDATING.md`](docs/UPDATING.md).

- **Equipos en la red local, fase 1: dos instalaciones en la misma red se encuentran y se emparejan.** Cada equipo
  tiene identidad propia y un nombre clave legible (Determined Stapler, Steady Copier), descubrimiento
  por red local y un apretón de manos de emparejamiento. **Apagado por defecto: con Equipos en off no se
  abre ningún puerto ni se escribe ningún archivo.** Nada del otro equipo se muestra antes de que
  confirmes, y nada tuyo se revela. Panel de Ajustes, sección EQUIPOS en la barra y diálogo de
  confirmación, en los cuatro idiomas. Una trama malformada ya no tumba el proceso.
- **Un agente trabado deja de ser invisible.** Figura *no disponible* con el motivo y desde cuándo; las
  tres capas que antes se contradecían leen una sola señal, así la herramienta de rescate ve lo que
  tiene que rescatar. Los avisos que rebotan esperan cada vez más y **paran a los seis intentos**:
  medido sobre el registro real, 1.402 reintentos se vuelven 12, y el 58% de los avisos del piso que
  consumía un solo agente se vuelve 1,2%.
- **El bus de mensajes reporta sus propias fallas.** Seis detectores dentro del ruteador ponen el estado
  terminal de entrega y la salud del bus en el registro, y se lo devuelven a quien envió: un mensaje que
  no se puede rutear vuelve marcado en vez de desaparecer.
- **La página de Michael recupera una fila.** El zoom de la terminal sube a la barra de arriba y la fila
  que ocupaba desaparece; el par Inbox/Terminal llega también a la pestaña Inbox sin agregar otra fila;
  el texto de mensajes en espera queda entre voz y enviar, y la caja de entrada se alinea con la terminal.
- **Una condensación de memoria que falla ya no se paga dos veces.** El mismo contenido sin cambios no se
  reintenta en el tick siguiente, y el umbral de 4 KB quedó fijado al valor que realmente se compila.
- **Dos cuentas de Codex, una por agente.** La sesión de cada agente puede apuntar a la cuenta que elijas
  en vez de a la única global, como ya funcionan las de Claude.
- **Los documentos de release dicen lo que se publica.** El paso de verificación nombra los `.sha256` que
  sí existen; el verificador de enlaces comprueba los artefactos que este fork produce en vez de pedirle
  a un repositorio ajeno un archivo que nadie publica; y hay pruebas que fallan si cualquiera de las dos
  cosas vuelve a desfasarse.
- **Andamiaje de pruebas:** un reemplazo textual que deja de coincidir ahora falla nombrando el literal
  que se movió, con un único helper compartido; y las guardas de árabe y chino saben qué textos están en
  inglés a propósito.
- **Nota de proceso: aterrizado no es corriendo.** Los arreglos de arriba están en el código desde que
  aterrizaron, pero la app instalada seguía siendo la 0.4.649 empaquetada, así que no estaban actuando en
  ninguna máquina. La noche del corte se perdieron cuatro mensajes en silencio —el bus todavía no reportaba
  sus propias fallas porque el arreglo que lo hace no estaba corriendo—. Recién empiezan a servir cuando
  esta versión está instalada y andando: ese es el motivo del corte, no un pendiente que quede abierto.

**English.** Everything that landed since 0.4.649 (d96cb00), 32 commits. How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **LAN Teams, Phase 1: two installs on the same network find each other and pair.** Each team gets a
  lasting identity and a readable key name (Determined Stapler, Steady Copier), local-network discovery
  and a pairing handshake. **Off by default: with Teams off no port is opened and no file is written.**
  Nothing about a peer is shown before you confirm, and nothing about you is disclosed. Settings panel,
  sidebar TEAMS section and confirmation dialog, in all four languages. A malformed frame no longer
  takes the process down.
- **A wedged agent stops being invisible.** It reads *not accepting*, with the reason and since when;
  the three layers that used to disagree now read one signal, so the rescue tool sees what it is meant
  to rescue. Bounced deliveries back off and **stop after six attempts**: measured against the real log,
  1,402 retries become 12, and one agent's 58% share of the floor's nudges becomes 1.2%.
- **The message bus reports its own failures.** Six detectors inside the router put terminal delivery
  state and bus health into the log and hand them back to the sender: a message that cannot be routed
  comes back marked instead of disappearing.
- **Michael's page gets a row back.** The terminal zoom moves into the header bar and the row it sat on
  is gone; the Inbox/Terminal pair reaches the Inbox tab without adding a row back; the waiting-messages
  hint sits between voice and send, and the composer lines up with the terminal.
- **A failed memory condense is no longer bought twice.** The same unchanged content is not re-attempted
  next tick, and the 4 KB threshold is now pinned to the value that actually ships.
- **Two Codex accounts, one per agent.** Each agent's sign-in can point at the account you choose instead
  of the single global one, the way the Claude accounts already work.
- **The release docs describe what we publish.** The verify step names the `.sha256` sidecars that exist;
  the link checker verifies the artifacts this fork produces instead of asking an upstream repository for
  a file nobody ships; and tests fail if either drifts back.
- **Test harness:** a verbatim replacement that stops matching now fails by naming the literal that
  moved, through one shared helper; and the Arabic and Chinese guards know which strings are English on
  purpose.
- **Process note: landed is not running.** The fixes above have been in the code since they landed, but
  the installed app was still packaged 0.4.649, so none of them were acting on any machine. On the night
  of the cut four messages were lost silently — the bus was not yet reporting its own failures, because
  the fix that makes it do so was not running. They start helping only once this version is installed and
  running: that is the argument for cutting it, not an item left open.

## [0.4.649] — 2026-09-16

**Español.** Todo lo que llegó desde la 0.4.648 (1b16fcb). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Un agente que no puede aceptar trabajo lo dice en la lista.** La lista muestra **NO ACEPTA (motivo)**
  —pausa, cierre de turno, presupuesto, cortacircuitos o una orden— tan fuerte como ON HOLD, y un pedido
  dirigido a él rebota en la app: quien lo mandó recibe un aviso con el motivo y desde cuándo, en vez de
  gastar el turno del otro. Los mensajes dirigidos al orquestador, las respuestas y los avisos siempre entran.
- **La nueva jornada le llega a un agente que se reanuda.** El aviso de cierre de turno ahora va por los dos
  rieles (una nota en la bandeja y un steer, con el mismo rango de la orden que revoca) y se vuelve a
  evaluar en cada arranque: restaurado, reiniciado, reconectado o en otra build sobre el mismo hive. Un
  agente que quedó con una orden vieja ya no se niega a trabajar.
- **Los tokens de MCP que exportás en `~/.bashrc` llegan a los agentes.** Una app abierta desde el menú del
  escritorio hereda el entorno de la sesión, no lo que exporta tu shell, así que `GITHUB_PERSONAL_ACCESS_TOKEN`
  o `BRAVE_API_KEY` nunca llegaban a claude ni a sus servidores MCP. Ahora se leen del shell de login, solo
  los nombres que el catálogo declara, una vez por sesión, y sin registrarlos en ningún lado.
- **El orquestador puede destrabar un agente.** Dos escalones: reenviar la nueva jornada, o reiniciar la
  sesión reanudándola. Es solo del orquestador, queda registrado, va uno cada cinco minutos y el reinicio
  llega recién después de un reenvío. En Configuración hay un interruptor para apagar el reinicio; el
  reenvío sigue andando. Nunca levanta una pausa ni un alto puestos por vos, y una detención que falla —o
  que lanza un error— igual arranca la espera, así que no se puede reintentar al toque.
- **Un archivo de configuración de Claude inválido dice su causa y su arreglo.** Si `~/.claude/.config.json`
  quedó vacío, ilegible o roto, el agente muestra la insignia A MEDIAS y un aviso que nombra el archivo, su
  tamaño y sus permisos, explica que claude lee ese archivo antes que `~/.claude.json` y da el arreglo exacto;
  el orquestador recibe un solo mensaje por archivo. La app nunca toca, edita ni borra nada ahí. Y si después
  de los reintentos no hay caso, el agente queda DESCONECTADO y NO ACEPTA trabajo en vez de archivado y
  perdido de vista.
- **La lista ya no inventa un rol.** El texto de ejemplo «a fresh harness» dejó de guardarse como rol (y se
  limpia de los que ya lo tenían); en su lugar aparece un perfil derivado del disco —líneas de memoria,
  si tiene worktree, qué tan reciente es su bandeja— y, si no hubo actividad en esta sesión, un «visto por
  última vez» en lugar de «sin actividad registrada». En el piso, la tarjeta del agente
  muestra ese perfil en itálica, y un rol que escribiste vos se muestra derecho: la tarjeta dice QUIÉN es
  el agente, no solo en qué carpeta trabaja.
- **La página de novedades y la tabla de descargas dicen la verdad.** La página que se abre con cada versión
  se armó para la 0.4.648, y la tabla de descargas nombra los archivos reales
  `MSPC-<versión>-<hash>-…` (Windows instalador y portable, Linux AppImage); se fue el texto de macOS, que
  esta bifurcación no compila.
- **Nota de proceso.** La suite completa ahora falla ruidosamente si corre fuera de `hive/bin/heavy`, que la serializa,
  y el chequeo de enlaces exige que la versión de la página de novedades sea la del `package.json`.

**English.** Everything that landed since 0.4.648 (1b16fcb). How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **An agent that cannot accept work says so on the roster.** The roster shows **NOT ACCEPTING (reason)** —
  a hold, closing time, budget, the breaker or a directive — as loudly as ON HOLD, and a request aimed at it
  bounces inside the app: the sender gets a notice with the reason and since when, instead of burning the
  other agent's turn. Messages to the orchestrator, replies and informs always get through.
- **A resumed agent is told the new shift.** The closing-time notice now goes on both rails (an inbox note
  and a steer, at the rank of the order it revokes) and is re-evaluated on every spawn: restored, respawned,
  reconnected, or another build on the same hive. An agent left under an old order no longer refuses work.
- **The MCP tokens you export in `~/.bashrc` reach your agents.** An app launched from the desktop menu
  inherits the session environment, not what your shell exports, so `GITHUB_PERSONAL_ACCESS_TOKEN` or
  `BRAVE_API_KEY` never reached claude or the MCP servers it starts. They are now read from the login shell —
  only the names the catalog declares, once per session, and never logged.
- **The orchestrator can unstick an agent.** Two rungs: resend the new shift, or restart the session by
  resuming it. Orchestrator only, always logged, one rung per agent every five minutes, and the restart comes
  only after a resend. Settings has a switch to turn the restart off; the resend still works. It never lifts
  a pause or a halt you set, and a stop that fails — or throws — still starts the cooldown, so it cannot be
  retried immediately.
- **An invalid Claude config file names its cause and its fix.** If `~/.claude/.config.json` is empty,
  unreadable or malformed, the agent shows the DEGRADED badge and a notice naming the file, its size and its
  mode, explaining that claude reads that legacy file before `~/.claude.json`, and giving the exact fix; the
  orchestrator gets one message per file. The app never touches, edits or deletes anything there. And when
  the retries run out, the agent is left DISCONNECTED and NOT ACCEPTING work instead of archived and out of
  sight.
- **The roster no longer invents a role.** The placeholder text "a fresh harness" is no longer saved as a role
  (and is cleared from those that already had it); in its place comes a profile derived from disk — memory
  lines, whether it has a worktree, how recent its inbox is — and, with no activity this session, a "last
  seen" caption instead of "no activity recorded". On the floor, the agent's card shows that
  profile in italics, and a role you wrote yourself shows plain: the card says WHO the agent is, not just
  which folder it works in.
- **The release page and the download table tell the truth.** The page that opens with each version was
  written for 0.4.648, and the download table names the real files `MSPC-<version>-<hash>-…` (Windows
  installer and portable, Linux AppImage); the macOS text is gone, since this fork builds no macOS artifact.
- **Process note.** The full suite now fails loudly if it runs outside `hive/bin/heavy`, which serializes it, and the
  link check requires the release page's version to match `package.json`.

## [0.4.648] — 2026-09-15

**Español.** Todo lo que llegó desde la 0.4.647 (a8a3873). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Un error de MemPalace ya no parece «sin resultados».** Una búsqueda, el resumen de arranque (wake-up) o
  la minería de la memoria que imprime un error ahora cuenta como falla y muestra ese error, aunque
  MemPalace termine con código 0. Antes se veía igual que una búsqueda vacía.
- **El catálogo de MCP ofrece solo conectores que existen.** Se van Google Workspace (su paquete nunca
  existió) y Postgres (archivado); GitHub y Brave pasan a sus servidores oficiales. GitHub necesita Docker,
  y su descripción ahora lo dice. Un valor vacío del catálogo ya no borra un token de GitHub o de Brave que
  ya exportás. Un archivo de contratación que nombra un conector quitado carga con un aviso en vez de
  rechazarse.
- **Skills › Explorar suma Local/personalizadas, un estante fijo con las skills oficiales de Anthropic y un
  grupo Documentos.** Documentos trae cuatro skills con licencia MIT que vienen incluidas y llegan a todos
  los agentes: docx, pptx y xlsx (leer y editar) y pdf (extraer). Las skills de documentos de Anthropic no
  tienen licencia abierta: se enlazan, nunca se incluyen.
- **La insignia A MEDIAS sobrevive a una recarga.** Un agente que sigue a medias conserva su insignia
  cuando la ventana se recarga o en una segunda ventana.
- **Un claude presente pero sin permiso de ejecución, en otra máquina:** un trabajador sin interfaz ahora le
  dice al orquestador que corra `chmod +x` en esa ruta (o que complete la instalación de npm) en vez de
  decirle que claude no está instalado.
- **Nota de proceso:** t-616 llegó a main antes de su revisión, incluido un commit titulado «wip:»; una corrida completa posterior, sin
  sandbox, dio 2843/2843 (ver board.md).

**English.** Everything that landed since 0.4.647 (a8a3873). How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **A MemPalace error no longer looks like "no results".** A search, the startup digest (wake-up) or memory
  mining that prints an error now counts as a failure and shows that error, even when MemPalace exits 0.
  It used to look just like an empty search.
- **The MCP catalog only offers connectors that exist.** Google Workspace (its package never existed)
  and Postgres (archived) are gone; GitHub and Brave move to their official servers. GitHub needs Docker,
  and its description now says so. An empty catalog value no longer blanks a GitHub or Brave token you
  already export. A hire file that names a removed connector loads with a warning instead of being refused.
- **Skills › Browse adds Local/custom, a pinned shelf of Anthropic's official skills, and a Documents
  group.** Documents brings four MIT-licensed skills that ship with the app and reach every agent: docx,
  pptx and xlsx (read and edit) and pdf (extraction). Anthropic's own document skills are not openly
  licensed: they are linked, never bundled.
- **The DEGRADED badge survives a reload.** An agent that is still degraded keeps its badge when the window
  reloads or in a second window.
- **A claude that is present but not executable, on another machine:** a headless worker now tells the
  orchestrator to run `chmod +x` on that path (or finish the npm install) instead of saying claude is not
  installed.
- **Process note:** t-616 landed on main before its review, including a commit titled "wip:"; a later full unsandboxed run gave 2843/2843
  (see board.md).

## [0.4.647] — 2026-09-15

**Español.** Todo lo que llegó desde la 0.4.646 instalada (e917f2e). Cómo actualizar otra instalación:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **Un agente que no escucha a su motor ahora se hace notar.** Kimi 0.43 cambió la forma de sus eventos de
  hooks y todos llegaban ilegibles: el piso seguía en verde mientras el control de herramientas del
  operador, el disyuntor y la opción de retomar la sesión estaban apagados. El puente ahora lee las dos
  formas, y cualquier agente cuyos eventos lleguen ilegibles (o cuyo puente nunca arrancó) queda marcado:
  una línea en el registro, una notificación y una insignia A MEDIAS en su tarjeta que se queda hasta que se
  recupera, con las notificaciones prendidas o apagadas. Un agente Kimi que ya estaba corriendo tiene que
  reiniciarse después de actualizar para que tome el arreglo.
- **Los nombres de cuenta de Claude siguen el idioma de la interfaz** en Ajustes › Cuentas, en las tarjetas
  de agente, en la lista del modo foco y en los selectores de Agregar y Editar agente. Un nombre que
  escribiste queda tal cual.
- **El selector de temas muestra el título oficial de cada serie** en cada idioma.
- **Un orquestador nuevo arranca con Opus 5** en Claude Code; en Codex sigue GPT-6 Astra con su esfuerzo
  por defecto. Solo aplica a una incorporación nueva: una instalación existente conserva el modelo guardado
  de su orquestador, y los agentes que ya tenés no cambian.
- **Ningún agente de la colmena arranca sin el candado de la colmena**, y **una colmena que no arranca durante
  la configuración** muestra la pantalla bloqueada con Reintentar en vez de quedarse en silencio.
- **Si el compositor cierra la app de golpe**, primero se cierran los agentes y después se libera el
  candado, así la próxima apertura arranca limpia. Los trabones del hilo principal quedan registrados
  (`main-stall` en `log.jsonl`).
- **Un orquestador reiniciado después de un error de configuración** espera a que el Claude reiniciado esté
  listo antes de su primer mensaje.
- **Slack:** el aviso de un mensaje retenido que no se pudo registrar se puede descartar y dice un mensaje o
  varios; el error del webhook para un mensaje retenido nombra el problema correcto.
- **Los modelos de Claude sugeridos (BYOK) son la familia actual**, y las pausas de la cafetería se ven
  como «...».
- **Windows:** las compilaciones mantienen la protección contra el cierre de la terminal (conpty), y una
  compilación que no la pudo aplicar falla en vez de salir rota.
- **Windows:** el paquete ya no lleva archivos nativos de otras plataformas (más liviano, mismo comportamiento).
- **Un claude que no se puede ejecutar ya no se elige.** Los resolvedores de motores aceptan solo un archivo
  ejecutable; un CLI presente pero sin permiso de ejecución muestra en el panel del agente cómo arreglarlo
  (`chmod +x`, o completar una instalación de npm incompleta) en vez de un «Permiso denegado» crudo.
- **Windows:** la 0.4.647 sale también para Windows, desde el mismo commit: una versión portable y un
  instalador, los dos sin firmar (SmartScreen avisa la primera vez: «Más información» → «Ejecutar de todas
  formas»).

**English.** Everything that landed since the installed 0.4.646 (e917f2e). How to update another install:
[`docs/UPDATING.md`](docs/UPDATING.md).

- **An agent that cannot hear its engine is now loud.** Kimi 0.43 changed the shape of its hook events and
  every one arrived unreadable: the floor stayed green while the operator's tool gate, the circuit breaker
  and session resume were off. The bridge now reads both shapes, and any agent whose events arrive
  unreadable (or whose bridge never started) is flagged: a log line, a notification, and a DEGRADED badge
  on its card that stays until it recovers, with notifications on or off. A Kimi agent that was already
  running needs a respawn after the update for the fix to take.
- **Claude account names follow the interface language** in Settings › Accounts, on the agent cards, in
  focus mode's roster and in the Add and Edit Agent pickers. A name you typed stays as written.
- **The theme picker shows each show's official title** in every language.
- **A new orchestrator starts on Opus 5** with Claude Code; on Codex it stays GPT-6 Astra at its default
  effort. Only a new onboarding gets it: an existing install keeps its orchestrator's stored model, and your
  existing agents don't change.
- **No hive agent starts without the hive lock**, and **a hive that fails to start during setup** shows the
  locked screen with Try again instead of silence.
- **If the compositor kills the app**, the agents are closed first and the hive lock is freed after, so the
  next launch starts clean. Main-thread stalls are logged (`main-stall` in `log.jsonl`).
- **An orchestrator restarted after a config error** waits for the restarted Claude to be ready before its
  first message.
- **Slack:** the notice about a held message that could not be recorded can be dismissed and says one
  message or several; the webhook's error for a held message names the right problem.
- **The curated Claude (BYOK) picks are the current family**, and the cafeteria's pause beats show as "...".
- **Windows:** builds keep the terminal crash guard (conpty), and a build that could not apply it fails
  instead of shipping broken.
- **Windows:** the package no longer carries other platforms' native files (smaller, same behaviour).
- **A claude that cannot run is no longer picked.** The engine resolvers accept only an executable file; a CLI
  that is present but not executable prints how to fix it in the agent's pane (`chmod +x`, or finish an
  incomplete npm install) instead of a raw "Permission denied".
- **Windows:** 0.4.647 ships for Windows too, from the same commit: a portable build and an installer, both
  unsigned (SmartScreen warns the first time: "More info" → "Run anyway").

## [0.4.646] — 2026-09-14

**Español.** La 0.4.646 se instaló sin sección propia; esto es lo que cambió desde la 0.4.6 (161acba..e917f2e).

- **La app empaquetada actualiza en el lugar a la 0.4.6 instalada** y usa su misma carpeta de configuración; la
  versión de Linux lleva el nombre MSPC, corre sobre Electron 43.7.0 y el AppImage ya no carga archivos
  nativos de otras plataformas (unos 16 MB menos).
- **La interfaz habla tu idioma en muchos más lugares:** menús, diálogos nativos y notificaciones del
  proceso principal, Ajustes, el IDE, el editor y las terminales, el selector de colmena, las leyendas de
  estado de los agentes, los errores de los flujos de agentes y la ventana de novedades.
- **Inbox (Pro):** PREGUNTAME es su primera pestaña; se suman TU EQUIPO (un hilo por agente), TODOS (todos los
  mensajes ruteados), AFUERA (webhooks y organización, con Aprobar y Rechazar), «Buscar mensajes» y un
  compositor.
- **Los mensajes de Slack entran al registro de disparadores, retenidos como un webhook:** un mensaje que no
  se pudo registrar nunca se reenvía; Slack tiene su sección en el historial y un modo en Ajustes.
- **La apariencia Pro se parece a la 0.5.2:** la página Agentes es una grilla de tarjetas con una tarjeta del
  orquestador; Tareas tiene Tablero, Lista y Tarjetas, búsqueda y «+ Nueva tarea»; Automatizaciones es una
  lista con detalle; Memoria y Grafo son una sola pantalla; las skills se ven en grilla; la barra lateral
  pliega sus secciones. La apariencia Office no cambia.
- **Recuperar:** reinicio forzado (el árbol entero de procesos, verificado), cambiar de carpeta, arranque
  limpio y «reiniciar y continuar»; un agente trabado lo dice en su encabezado; los agentes archivados se
  pueden restaurar, y un reinicio marca DESCONECTADO a un agente sin terminal en vez de archivarlo.
- **Candado de colmena:** dos apps ya no pueden abrir la misma colmena; al arrancar se abre la última colmena
  sin el selector (se elige en Ajustes).
- **Ventana de uso:** cada agente conoce su plan y la ventana de uso real de su cuenta, y el disyuntor frena a
  un agente de Claude cuando su ventana de 5 horas llega al 85% (editable).
- **Claude Code:** un claude nunca arranca mientras su archivo de configuración es un marcador del sandbox, y
  uno trabado en «Configuration error» se reinicia solo; un envío automático nunca contesta un menú de
  Claude Code ni escribe encima de lo que estás tipeando; /remote-control vuelve a dispararse tras un
  reinicio.
- **Nada se pierde en silencio:** config.json y tasks.json no se reinician solos, `log.jsonl` y el registro de
  costos rotan a los 50 MB en archivos que se conservan, y una señal de cierre del sistema ejecuta el
  apagado ordenado. Perder la ventana ya no mata el piso, y en Linux el OOM mata solo al agente afectado.
- **Seguridad:** el proceso principal decide qué carpetas puede tocar la interfaz y las credenciales quedan
  afuera; permisos denegados por defecto; instalar, quitar y mostrar skills no puede escaparse por un
  symlink.
- **Además:** una pastilla flotante (apagada por defecto) dicta a Michael y le manda capturas de pantalla;
  «abrir una terminal en esta carpeta» funciona en Windows; un comando de Kimi con `-p` y `--auto` pierde
  `--auto` para que Kimi arranque; sin barra de menú nativa en Linux y Windows (el menú y sus atajos
  siguen).

**English.** 0.4.646 was installed without a section of its own; this is what changed since 0.4.6
(161acba..e917f2e).

- **The packaged app updates the installed 0.4.6 in place** and uses its config folder; the Linux build
  carries the MSPC name, runs on Electron 43.7.0, and the AppImage no longer ships other platforms' native
  files (about 16 MB smaller).
- **The interface speaks your language in far more places:** the main process's menus, native dialogs and
  notifications, Settings, the IDE, the file editor and the terminals, the hive picker, the agents' status
  captions, the agent flows' errors and the release-notes window.
- **Inbox (Pro):** ASK ME is its first tab; YOUR TEAM (one thread per agent), EVERYONE (every routed message),
  OUTSIDE (webhooks and org, with Approve and Reject), "Search messages" and a composer join it.
- **Slack messages join the trigger ledger, held like a webhook:** a message that could not be recorded is
  never sent on; Slack gets its own section in the history and a mode in Settings.
- **The Pro skin looks like 0.5.2:** the Agents page is a grid of cards with an orchestrator card; Tasks has
  Board, List and Cards, search and "+ New task"; Automations is a list with a detail pane; Memory and Graph
  are one screen; skills show as a grid; the sidebar folds its sections. The Office skin is unchanged.
- **Recover:** a forced restart (the whole process tree, verified gone), change folder, clean start and
  "restart and continue"; a stuck agent says so in its header; archived agents can be restored, and a
  restart marks an agent with no terminal DISCONNECTED instead of archiving it.
- **Hive lock:** two apps can no longer open the same hive; at startup the last hive opens without the picker
  (the choice is in Settings).
- **Usage window:** each agent knows its plan and its account's real usage window, and the circuit breaker
  stops a Claude agent when its 5-hour window reaches 85% (editable).
- **Claude Code:** a claude never starts while its config file is a sandbox placeholder, and one stuck at
  "Configuration error" is restarted; an automated submit never answers a Claude Code menu or types over
  what you are typing; /remote-control fires again after a restart.
- **Nothing is lost silently:** config.json and tasks.json never reset on their own, `log.jsonl` and the cost
  ledger roll over at 50 MB into archives that are kept, and an OS quit signal runs the orderly teardown.
  Losing the window no longer kills the floor, and on Linux the OOM killer takes only the affected agent.
- **Security:** the main process decides which folders the interface may touch and credentials stay out of
  them; permissions are denied by default; installing, removing and revealing skills cannot escape through
  a symlink.
- **Also:** a floating puck (off by default) dictates to Michael and sends him screenshots; "open a terminal at
  this folder" works on Windows; a Kimi command with both `-p` and `--auto` loses `--auto` so Kimi starts; no
  native menu bar on Linux and Windows (the menu and its shortcuts stay).

## [0.4.6] — 2026-08-27

**The release that speaks your language and updates itself.** The interface runs in Chinese and
Arabic, the auto-updater downloads and installs a new build end to end, fonts ship inside the app so
a blocked network never leaves you on a blank window, and the way agent engines are launched is
hardened.

### Added

- **The interface speaks Chinese and Arabic.** Every string is translated (nothing falls back to
  English) and the terminals read right to left under Arabic. The physical-direction sweep — padding
  and icons that still mirror the wrong way on some screens — is tracked as the next piece of work.
- **`message_sent` telemetry.** A single anonymous event closes the activation funnel by counting
  the messages a person sends to an agent — a count and nothing else: no text, no length, no content
  of any kind. Counted at the submit, never per keystroke, and suppressed by every existing opt-out.
  [`TELEMETRY.md`](TELEMETRY.md) lists it like every other event.
- **The ASK ME card renders markdown.** Questions arrived with their asterisks and backticks on
  screen, because the card printed the raw text. It now renders the same way the file preview does:
  emphasis, bullets, `code`, tables, and links that open in the browser instead of navigating the
  app. The task detail's Q&A trail renders too, answers included. A single newline is still a line
  break, so a question written as plain text looks exactly as it did before. Raw HTML is still shown
  as text rather than parsed, which is what keeps agent-written markdown safe to display.
- **Agents are told to format what they ask you.** The orchestrator prompt and `PROTOCOL.md` now
  ask for a bold lead line, backticks around paths and commands, and bullets whenever a question has
  more than one option.

### Fixed

- **The auto-updater installs a new build end to end.** The title-bar badge advances from check to
  available to downloading to downloaded on its own, and the action at the end restarts into the new
  version. This is the release that proves that path — a build's own updater is only exercised by the
  next release.
- **Fonts ship inside the app.** The renderer and the release drop no longer fetch Google Fonts at
  launch, so the app opens at the same speed on any network, including one where Google is blocked.
  The release drop can no longer white-screen while a stylesheet loads: its fonts are bundled, its
  content-security policy denies a remote stylesheet outright, and a loader covers the frame until it
  paints.
- **Settings has one Save button.** The Connections tab stops repeating itself; the REST API, MCP,
  Slack and webhook sections each keep their place.
- **IME typing no longer sends early.** Pressing Enter to choose a Chinese or Japanese candidate
  picks the word instead of firing the message with half-typed text.

### Security

- **Engine command launching is hardened.** The name of the CLI an agent launches is validated
  before it is resolved against your PATH, so only a plain command name or an absolute path reaches a
  shell.

### Thanks

16 community pull requests from 13 contributors landed in this release, one of them (#213)
re-implemented rather than merged:

- [#156](https://github.com/chaitanyagiri/munder-difflin/pull/156) [@gpechieu](https://github.com/gpechieu): the roster empty-write guard stays armed after a refused write
- [#205](https://github.com/chaitanyagiri/munder-difflin/pull/205) [@Schopenhauer-loves-Hegel](https://github.com/Schopenhauer-loves-Hegel): the react-i18next multilingual UI foundation, shipping the Chinese translation
- [#213](https://github.com/chaitanyagiri/munder-difflin/pull/213) [@abo123v-glitch](https://github.com/abo123v-glitch): the Arabic/RTL terminal rendering recipe (re-implemented into this release)
- [#225](https://github.com/chaitanyagiri/munder-difflin/pull/225) [@jhinzzz](https://github.com/jhinzzz): Codex hive sessions are visible to usage scanners
- [#242](https://github.com/chaitanyagiri/munder-difflin/pull/242) [@raifemre](https://github.com/raifemre): the localStorage roster fallback is scoped to the hive that wrote it
- [#243](https://github.com/chaitanyagiri/munder-difflin/pull/243) [@L422Y](https://github.com/L422Y): the ASK ME question renders as markdown
- [#248](https://github.com/chaitanyagiri/munder-difflin/pull/248) [@djbiz](https://github.com/djbiz): a floor rebuild that cannot get a WebGL context retries instead of failing
- [#270](https://github.com/chaitanyagiri/munder-difflin/pull/270) [@BUGHUNTER-SACHIN](https://github.com/BUGHUNTER-SACHIN): /compact is not enqueued for an undeliverable agent
- [#271](https://github.com/chaitanyagiri/munder-difflin/pull/271) [@HsienW](https://github.com/HsienW): a typed hook-event payload contract
- [#282](https://github.com/chaitanyagiri/munder-difflin/pull/282) [@savvaskoualis](https://github.com/savvaskoualis): a renamed god identity no longer reverts to "Michael"
- [#284](https://github.com/chaitanyagiri/munder-difflin/pull/284) [@HundredBillion](https://github.com/HundredBillion): the Settings save button moves into the modal footer
- [#286](https://github.com/chaitanyagiri/munder-difflin/pull/286) [@HundredBillion](https://github.com/HundredBillion): every config write is announced so Settings stops going stale
- [#310](https://github.com/chaitanyagiri/munder-difflin/pull/310) [@LavaDMan](https://github.com/LavaDMan): the hive-hook-node test no longer races its own stdin write
- [#317](https://github.com/chaitanyagiri/munder-difflin/pull/317) [@aaroncoville](https://github.com/aaroncoville): usage resets when a PTY exits
- [#323](https://github.com/chaitanyagiri/munder-difflin/pull/323) [@aaroncoville](https://github.com/aaroncoville): the WebGL context is released when a terminal's renderer tears down
- [#339](https://github.com/chaitanyagiri/munder-difflin/pull/339) [@aaroncoville](https://github.com/aaroncoville): the model catalog is brought up to date

## [0.4.5] — 2026-08-22

**The release that fixes the things you trusted and were quietly wrong.** Cost reporting was off
by more than half after a restart, semantic memory never worked on Apple Silicon, and agents
could not talk to each other reliably. All three are fixed, alongside weekday scheduling,
clickable paths in terminal output, one editor instead of two, and 23 community pull requests.

### Added

- **Weekday scheduling for triggers.** A trigger can run at a time of day on chosen weekdays
  rather than only on a fixed interval, and the schedule is DST safe.
- **Every path in terminal output is clickable.** Markdown opens the preview, source and config
  open in the IDE, and images, archives and anything we cannot honestly render are revealed in
  Finder or Explorer instead of being opened. A path token is never handed to the OS "open with
  default app" call, so a printed `installer.dmg` cannot become an execution.
- **Manual updates download on click,** with install steps for the platform you are on. The
  title-bar badge is always the manual path, auto-update stays in Settings, and the badge says
  `latest` once a check confirms you are current.
- **The first run after an update shows that release's page.**
- **A hero card at the top of Settings** with your version, your plan, and a way back to the
  release notes.
- **A 1:1 hold** that tells Michael to leave an agent alone.
- **Editable agent names,** and Michael can choose a worker's avatar and accent when he hires.
- **Gemini CLI and Cursor Agent** join the engine list.
- **Edit an agent from inside focus mode,** next to its name.

### Added

- **`update_applied` telemetry.** The app now reports, once, on the first start after its own
  version changes: `update_applied { from_version, to_version }`. Auto-update health was the one
  thing we had no way to see — a release is delivered in place, and the only evidence we had was
  installs that happened to show events on two versions. `from_version` is `unknown` for an
  install that predates the event, so the first release carrying it is measurable rather than
  silent for a cycle. Both values are version strings; nothing new about you is collected, the
  same opt-outs apply, and [`TELEMETRY.md`](TELEMETRY.md) lists it like every other event.
  A `via` property says whether the app's own updater installed it (`auto`), something else moved
  the version (`manual`), or there was no update log to read (`unknown`) — read from the update
  log the app already keeps, so it works for installs updating from a version released before
  this one. A restart the user asked for that then quietly installed nothing counts as `manual`,
  not `auto`, because the log names which build started next.

### Fixed

- **Cost is reported over the app's lifetime, not since the last restart.** The telemetry counter
  reset on every launch while the session id stayed the same, so the floor under reported spend
  by 59 percent. It is now folded from the ledger, with a separate session figure alongside it.
- **Semantic memory works on Apple Silicon.** CoreML overflowed the quantized embedding graph,
  every vector came back NaN, and chroma rejected every upsert. Embeddings are pinned to CPU
  on macOS.
- **Agent-to-agent messaging is reliable.** A main-process watchdog wakes an idle worker sitting
  on an undrained inbox, stale nudges no longer fire at an inbox that has since been drained,
  mail to an id with no inbox is bounced and logged rather than dropped, the per-agent steer
  queue is capped, webhook dispatch is atomic, and `PROTOCOL.md` refreshes on boot.
- **Restart to update no longer sticks** when a running agent makes the app refuse to quit.
- **Focus mode survives a restart,** the close button no longer drops you to the sidebar, and the
  focused terminal refits when the roster changes.
- **Terminals follow the window theme.** Running TUIs are told when the theme flips, OSC colour
  queries are answered, and Crush and OpenCode are handed the theme at spawn.
- **A partial ANSI escape carries across pty chunks** instead of printing as garbage.
- **Windows agent processes quit when the app does.**
- **Buttons in a squeezed row no longer paint over their neighbours,** and the sidebar header
  drops its button labels before it drops the agent's name.

### Changed

- **One editor.** The fullscreen file overlay is gone. Markdown, source and images all open in
  the IDE, whose git rail is now collapsed by default and carries a git mark.
- **The renderer runs inside Chromium's sandbox.**

### Thanks

All 23 of these community pull requests landed in this release:

- [#157](https://github.com/chaitanyagiri/munder-difflin/pull/157) [@gpechieu](https://github.com/gpechieu): inherited Claude Code session markers are stripped from an agent's PTY env
- [#158](https://github.com/chaitanyagiri/munder-difflin/pull/158) [@gpechieu](https://github.com/gpechieu): semantic memory works on Apple Silicon again: embeddings are pinned to CPU on macOS
- [#159](https://github.com/chaitanyagiri/munder-difflin/pull/159) [@gpechieu](https://github.com/gpechieu): reliable spawn, teardown and floor cards for the workers Michael hires
- [#165](https://github.com/chaitanyagiri/munder-difflin/pull/165) [@rajpreetcodes](https://github.com/rajpreetcodes): a `~` in the harness home folder resolves, so setup cannot die on ENOENT
- [#171](https://github.com/chaitanyagiri/munder-difflin/pull/171) [@KrushanPatel](https://github.com/KrushanPatel): CONTRIBUTING.md matches the platforms the app actually supports
- [#175](https://github.com/chaitanyagiri/munder-difflin/pull/175) [@rekcilyssup](https://github.com/rekcilyssup): a main-process watchdog wakes an idle worker sitting on an undrained inbox
- [#176](https://github.com/chaitanyagiri/munder-difflin/pull/176) [@FenjuFu](https://github.com/FenjuFu): Gemini CLI joins the engine list
- [#177](https://github.com/chaitanyagiri/munder-difflin/pull/177) [@TTAWDTT](https://github.com/TTAWDTT): each agent's live context-window occupancy shows in the roster
- [#178](https://github.com/chaitanyagiri/munder-difflin/pull/178) [@gpechieu](https://github.com/gpechieu): a god-hired worker gets a floor card, and it archives when the worker dies
- [#179](https://github.com/chaitanyagiri/munder-difflin/pull/179) [@kdahal7](https://github.com/kdahal7): `statAbs` expands `~`, so a path resolves the same way on every platform
- [#181](https://github.com/chaitanyagiri/munder-difflin/pull/181) [@TTAWDTT](https://github.com/TTAWDTT): webhook dispatch goes through an atomic add, so a stale ledger cannot overwrite it
- [#184](https://github.com/chaitanyagiri/munder-difflin/pull/184) [@TTAWDTT](https://github.com/TTAWDTT): the per-agent steer queue is capped, which bounds memory on a stalled agent
- [#185](https://github.com/chaitanyagiri/munder-difflin/pull/185) [@hyperstream-pro](https://github.com/hyperstream-pro): mail to an id with no inbox is bounced and logged instead of dropped
- [#186](https://github.com/chaitanyagiri/munder-difflin/pull/186) [@BUGHUNTER-SACHIN](https://github.com/BUGHUNTER-SACHIN): tests cover the Notifications and Stop idle-detection branches
- [#187](https://github.com/chaitanyagiri/munder-difflin/pull/187) [@hyperstream-pro](https://github.com/hyperstream-pro): a stale inbox nudge no longer wakes an agent against an inbox that is already empty
- [#190](https://github.com/chaitanyagiri/munder-difflin/pull/190) [@swarnendu19](https://github.com/swarnendu19): agent names can be edited after spin-up
- [#199](https://github.com/chaitanyagiri/munder-difflin/pull/199) [@amey-op](https://github.com/amey-op): the Antigravity queue no longer wedges for 30 seconds
- [#203](https://github.com/chaitanyagiri/munder-difflin/pull/203) [@lifelmy](https://github.com/lifelmy): the Crush config env points at the agent's own directory
- [#210](https://github.com/chaitanyagiri/munder-difflin/pull/210) [@chaitanyagiri](https://github.com/chaitanyagiri): the art licence claims are true again, Modern Interiors is bought
- [#214](https://github.com/chaitanyagiri/munder-difflin/pull/214) [@pontusm](https://github.com/pontusm): Windows agent processes quit when the app does
- [#219](https://github.com/chaitanyagiri/munder-difflin/pull/219) [@chaitanyagiri](https://github.com/chaitanyagiri): engine availability is checked before Michael's engine is committed
- [#226](https://github.com/chaitanyagiri/munder-difflin/pull/226) [@chaitanyagiri](https://github.com/chaitanyagiri): the floor reports lifetime spend, not spend since the last app restart
- [#227](https://github.com/chaitanyagiri/munder-difflin/pull/227) [@scy73](https://github.com/scy73): the renderer runs inside Chromium's sandbox

## [0.4.4] — 2026-08-18

**Windows agents can finally talk to each other** — and the first run stops silently failing.
Two bugs made the core product not work on the platform that accounts for roughly half of all
downloads, and a third meant a brand-new install never started the services that carry messages
between agents. Alongside them: a rebuilt dark mode, a Skills browser, a Prerequisites page, and
release notes that can carry their own designed page.

### Fixed

- **Agent-to-agent messaging on Windows.** The hive protocol reaches an agent as a multi-line
  command-line argument. A `.cmd` cannot go to `CreateProcess`, so any non-`.exe` target ran via
  `cmd.exe /d /s /c "…"`, and cmd.exe cuts an argument at its first newline — taking the block
  that names `inbox/` and `outbox/` with it. Agents booted, rendered, looked healthy, and had no
  idea they could message anyone. Prompt-carrying spawns now decode the npm shim and launch its
  real interpreter with an argv array; anything undecodable falls back to the previous behaviour.
- **Windows OpenCode specifically.** `opencode-ai`'s bin is a compiled binary, so npm writes an
  interpreter-less shim that the first fix did not model — it returned null for every Windows
  OpenCode install and fell back to the truncating path. Direct-executable shims are now handled,
  and the previously silent fallback logs the target it could not decode.
- **A fresh install never started its hive services.** `bootstrapHiveServices()` early-returns
  while `harnessHome` is null, which is exactly the state a first run boots in; onboarding then
  set the home without re-bootstrapping. The message router, hook server, telemetry collector and
  mission scheduler stayed dead for the whole session — mail never moved and agents never
  reported. Now bootstrapped on the `null → set` transition.
- **The setup wizard could not be finished.** `~/HarnessAgents` persisted with a literal `~` and
  died on `ENOENT: mkdir`; the folder field also never pre-filled, because it read
  `window.process.env.HOME`, which is always undefined under `contextIsolation`. An empty folder
  now fails at step one instead of after step four, and the panel no longer overflows a short
  screen.
- **"Restart & Continue" had nothing to resume.** The live session id is now recorded from a
  second source, so continuing works even when a hook never lands.
- **Dark mode was unreadable in a specific way.** `ink-300` measured 1.73–2.09:1 against every
  surface, and it is the structural token — 187 uses, 93 as 1px borders — so every control's edge
  was invisible and the UI read as flat grey. Now 3.4–4.0:1, on a softer ground with warm
  off-white text. The selected Command Center tab measured 1.55–1.87:1 (near-white on a light
  accent); a new `--cth-on-accent` token takes it to 7.0–8.5:1.
- **OpenCode ran a model you might not own.** It preselected a BYOK slug and silently fell back
  when the key was absent, while every surface kept reporting the model it had asked for.
- Terminal copy strips the CLI's quote rail and agent terminals run in UTF-8; dictation pastes
  what was just said; task-ledger mutations are atomic; a frozen context reading no longer
  re-fires `/compact` hourly; one odd message id no longer silences an agent's wake nudge; the
  cost ledger stays out of the hive's git history; a root cwd no longer resolves to the projects
  directory; the office floor stops rendering when nobody is looking at it.
- Agent selection is visible on every card including Michael's — it used to be drawn in each
  agent's own accent and was invisible on the one card that was always framed.

### Added

- **Skills** — installed skills across Claude Code, OpenCode and Codex with scope precedence,
  plus a browsable catalog of 227 with search, category and publisher filters, install and
  uninstall. Installs are bounded and containment-checked; uninstall refuses anything that is not
  a `SKILL.md` folder inside a managed root.
- **Prerequisites** (Settings) — live status for uv, git, Node, MemPalace and every agent engine,
  with real paths, platform-correct install commands, and a button that asks Michael to fill the
  gaps.
- **Release drops** — a release body can carry an authored HTML page, rendered in a sandboxed
  iframe (`sandbox=""` + `default-src 'none'`) as a centered modal.
- **Settings hero card** — version, plan, sponsor and a way to reopen the release notes, with its
  contents fetched from `docs/hero.json` so they can change without a build.
- IDE image preview (PNG/SVG/markdown embeds), agent-named title, real shortcut hints.
- The update notification says what changed, and asks for a star at most once ever.
- Grok 4.6 in the model picker.
- Dictation setup guidance behind an info mark on the voice button, including that Groq is free.
- `pause` and `halt` explain what they do on hover.
- Fullscreen gained `open` (terminal at the agent's cwd) and `✕` (end + archive), and its roster
  cards now show model, project and a context gauge.

### Changed

- One card size for every agent; Michael is distinguished by surface, not by a heavier border.
- Command Center tabs wrap when docked and scroll in fullscreen; the `commands` tab was removed.
- Prerequisites moved out of the Command Center into Settings — it is machine-wide state, not
  something about the agent whose terminal you are reading.

### Thanks

Community fixes in this release: [@gts-47](https://github.com/gts-47) (#129, #130,
#131, #132, #133, #134, #143, #144) and [@baziyer](https://github.com/baziyer) (#142).

## [0.4.3] — 2026-08-13

**A new brand mark: Michael's portrait replaces the "MD" tile.**
The logo is now the character the product is about, drawn in the app's own pixel art on the brand
yellow. It is authored as pure vector (`docs/logo.svg`) and every raster is generated from that
one source by `tools/make-logo.cjs`, so the site, the app and all three platform icons can no
longer drift apart. Appearance only — no functional change.

### Changed
- **Logo replaced everywhere** — `build/icon.{svg,png,ico,icns}`, `docs/logo.svg`,
  `docs/logo.png`, `docs/logo-light.png`, the site header and favicon, the in-app toolbar and
  window icon, and the README header.
- **App icons are natively multi-resolution** — `.icns` spans 16→1024 with the macOS drop shadow;
  `.ico` carries 16/32/48/64/128/256. Previously both were built around a single 1024px raster.
- **Site CTA buttons are brighter by default.** `.btn.primary` drew its fill from `--accent`,
  which also colours accent *text* and so must stay dark enough to read on a white page — the
  light theme's `#E5A00D` made the download button read brown. Fills now use dedicated
  `--accent-fill` / `--accent-fill-hover` tokens, starting at the old hover colour.
- **The Product Hunt thumbnail** (`docs/media/ph-thumbnail-240.gif`) sits on the brand yellow
  instead of a pale tint, matching the new mark.

### Added
- `tools/make-logo.cjs` — generates the SVG plus every PNG, the `.ico` and the `.icns` from the
  sprite in `src/renderer/src/scene/office/portraitArt.ts`. No external image tooling.
- `docs/favicon-32.png` and `docs/apple-touch-icon.png` — native-size icons, so browsers stop
  downsampling a 512px portrait.

### Fixed
- `docs/llms.txt` advertised 0.4.1 two releases after the fact. `tools/check-release-links.cjs`
  now checks it, so it cannot silently drift again.
- README version badge and status note had been stuck at 0.4.0 since two releases ago.

## [0.4.2] — 2026-08-13

**Anonymous usage stats — documented, opt-out, and off in forks.**
The project previously had zero insight into whether anyone launches the app or which features
get used. This release adds a minimal, anonymous product-analytics layer (PostHog), governed by
a public contract: [TELEMETRY.md](TELEMETRY.md) lists every event and property, and the code
enforces that list as a hard allowlist.

### Added
- **Anonymous usage events** (`src/main/analytics.ts`): `first_run`, `app_launched`,
  `agent_spawned` (engine name only), `feature_used` (fixed enum, once per session), and
  `session_ended` (coarse duration bucket). Common properties are app version, OS, and CPU
  arch — nothing else. No prompts, transcripts, file paths, repo names, or identifiers of any
  kind; events are PostHog *anonymous events* (`$process_person_profile: false`), keyed by a
  random install UUID that lives in the app's user-data dir.
- **Consent surfaces**: a "Share anonymous usage stats" toggle on the final onboarding step and
  in Settings → General (`telemetryEnabled`, default on = opt-out). The standard `DO_NOT_TRACK`
  env var is respected unconditionally.
- **[TELEMETRY.md](TELEMETRY.md)** — the complete public contract, linked from the README.

### Note
The PostHog key is injected only in release CI (`POSTHOG_KEY` secret). **Building from source or
forking the repo produces a build with no key, and the entire analytics module is a no-op** — a
fork never sends events anywhere.

## [0.4.1] — 2026-08-13

**The app says what the site says.**
munderdiffl.in describes Munder Difflin as a clone of you that works around the clock; the app
still called it a "GOD agent." This release closes that gap. Wording only — no behaviour changes.

### Changed
- **Michael is your clone.** Onboarding refers to him as your clone throughout, and his card on
  the floor now carries a **BOSS** tag instead of **GOD** — he's the boss of the agents, you're
  still the boss of him.
- **Onboarding leads with the product, not the feature list.** The first screen opens on "a clone
  of you, working 24/7"; step 2 is "your clone's engine."
- **The engine card names all ten engines.** It had advertised three (Claude Code, Antigravity,
  Codex) since before seven more shipped — Grok, Kimi, Qwen, OpenCode, Crush, pi and Copilot are
  now named too.
- **Site copy fixes.** A misspelled "requrired" in the hero, `cli` → `CLI`, a pricing FAQ that
  named plans ("Basic"/"Pro") the pricing table doesn't sell, and an interactive demo card that
  claimed a clone ran on Cursor — which is not one of the supported engines.
- **README back in sync.** It listed nine engines (Qwen was missing in four places) and still
  reported v0.3.8.

### Note
The `god` agent id, the hive folder layout, and message routing are **unchanged**. Existing hives,
memory, and running agents carry over as-is; there is nothing to migrate.

## [0.4.0] — 2026-08-12

**The brand grew up — and the landing page with it.**
Munder Difflin now looks like one product everywhere: a yellow "MD" mark, matching app icons on
every platform, and a rebuilt munderdiffl.in that shows the real app instead of describing it.

### Added
- **Real app screenshots on the landing page.** The Add Agent dialog, the memory panel, and
  Settings → Autonomy & Budgets — captured from the actual app, not mockups.
- **A live demo video in the hero.** The old static home-screen shot is now a looping screen
  recording of the office floor with a live agent terminal.
- **Clone-to-clone chat and encrypted-wire visuals** with request-a-demo contact points for the
  Teams features.

### Changed
- **New app icon.** The dock/taskbar icon is now the yellow "MD" tile on every platform
  (macOS .icns with proper margins and shadow, Windows .ico, Linux .png), matching the in-app
  logo and the site favicon.
- **Landing page defaults to bright (light) mode.** Dark stays one click away and remembered.
- **Landing accent is yellow again** — bright amber in light mode, gold in dark — applied across
  buttons, diagrams, the Pokédex-style floor sim, and the pricing cards.
- **Pricing reframed around the two services** — Private Cloud (a dedicated sandbox VM per clone)
  and Private Network (E2E-encrypted clone-to-clone wire) — with a team-size slider.
- **Social previews refreshed.** New Open Graph card and copy that match the current product.

## [0.3.9] — 2026-08-11

**Ask the app whether it's up to date.**
Settings → General now names the running version, says whether it is the latest, and offers one
button that states what it does. Shipped now because 0.3.8 needs to reach people who already
installed it.

### Added
- **Check for updates, in Settings.** A block at the top of **Settings → General** that always
  answers "am I on the latest?": the version you're on, whether a newer one exists, and a single
  button — **Check for updates** → **Download v0.4.0** → **Restart to update** — plus the verbatim
  error when a check fails. It shares the status stream, the reducer and the state machine with the
  toolbar chip, so the two can never disagree about what is installed; only the wording differs,
  because a chip that must stay quiet when everything is fine is no use to someone who opened
  Settings to ask.

### Changed
- **Fullscreen roster avatars are larger.** They were rendered at 1× — an 18-pixel figure — and the
  tile width was free to grow past that, so a wider roster just padded the same small sprite.
  Portrait size now moves in half-sprite steps and the art is drawn at the tile's width.

### Removed
- **The usage-limit hold, entirely.** Shipped in the first v0.3.8 tag; it did not release. Agents
  held behind a limit stayed held — the stated reset never arrived, and the manual **resume now**
  button returned them to the held state instead of draining their queue. Delivery behaves as it
  did in 0.3.7. `rateLimit.ts`, `limitGate.ts`, `useLimitWatch.ts`, the banner, the Settings
  section, the config keys and their IPC are all gone, along with the compaction gate that had been
  layered on top of them.

## [0.3.8] — 2026-08-11

**Memory condensation works for the first time.**
The harness had been reading Claude Code transcripts from a directory that has not existed for
months, so the summarizer never had anything to summarize — and nothing errored, because an absent
directory reads as "no transcripts yet". That is the headline fix. Behind it, a run of things that
had been quietly costing tokens or hiding in plain sight: compaction firing on two schedules at
once, a commit history that rendered no commit messages, and buttons whose labels were invisible in
dark mode.

### Added
- **Triggers hub.** Schedules, inbound webhooks, context rules and peer messaging now share one
  home in Settings, with a history of what fired and what it did.
- **Collapsible panels.** The IDE's git rail folds away to give the file tree its height back, and
  the fullscreen roster folds for a full-width terminal. Both remember the choice.
- **The OpenAI key can be set where voice is explained.** Settings → Voice now carries the field
  itself, names the model it pays for (`gpt-realtime-2.1`), and the disabled Talk button links
  straight to it.

### Fixed
- **Claude Code transcripts were read from a directory that has not existed for months.**
  `projectDir()` built the pre-2026 project key — leading slash dropped — while Claude Code dashes
  every non-alphanumeric character. Nothing errored, because every caller reads an absent directory
  as "no transcripts yet", so memory condensation had never once succeeded: a long run of
  `condense-abort`s and zero successes, each failed attempt still writing a full backup first. The
  offline usage reconciler and cross-cwd session-resume read and wrote the same wrong path. Found
  and diagnosed by [@gts-47](https://github.com/gts-47).
- **Compaction ran on two schedules at once.** The hourly ops standup carried an `autoCompact`
  flag that the context trigger was supposed to have replaced, so a default install requested
  compaction on both cadences — and turning the trigger off left the standup compacting anyway.
  There is now one control, and its off-switch is honest.
- **Duplicate `/compact` messages piled up in the queue** and fired together, each answering
  "nothing to compact" after the first had done the work. One pending compaction per agent is now
  enforced in the message store, where no caller can route around it.
- **The commit history is legible.** It rendered through a library that positions rows at a fixed
  64px regardless of the spacing it draws the graph at (rows overlapped), reserves 500px for the
  graph regardless of available width (text was squeezed into the remainder and wrapped), and
  never displayed the commit subject at all. It is now drawn directly and fits any panel width.
- **Disabled buttons were unreadable, and icons vanished on dark buttons.** Disabled fills swapped
  to a mid surface while the label kept its inverted colour — roughly 1.4:1 in dark mode. Icons
  were painted in the same token as a primary button's fill, so the arrow on **Send** was
  invisible whenever it was enabled.
- **Two scrollers that never scrolled** — the IDE's changed-file list and the per-commit file list.
  `overflow: auto` inside a capped column sizes to its content without `flex: 1`, so it overflowed
  the cap rather than reaching its own scroll threshold.
- **Codex hooks stopped timing out after 1s.** Codex reads `timeout` as seconds and normalises it
  with `.max(1)`, so the `timeout: 0` sentinel copied from Claude's config meant *one second*, not
  "no timeout" — every Codex worker logged a failed SessionStart hook.
- **Every download link on the release page 404'd.** They carried a version-pinned filename that
  stopped resolving four releases ago; mac downloads fell from ~118 to single digits. The release
  gate now refuses to ship links that don't resolve.
- **A tooltip clipped by the agent dock**, and the missing-key notice that overflowed the agent
  card.

### Changed
- Scheduled auto-compact is held while any provider is rate-limited: `/compact` is a model call,
  and sending it into a capped CLI spends a rejected attempt *and* parks a `/compact` ahead of
  your real backlog.

## [0.3.7] — 2026-08-08

**Auto-update, fixed.**
It never ran. Not once, in any packaged build, since it shipped in v0.3.4 — and the app had no
way to tell you so.

### Fixed
- **The native updater actually runs.** `electron-updater` is CommonJS and exposes `autoUpdater`
  through a lazy `Object.defineProperty` getter, which Node's `cjs-module-lexer` cannot see. So
  `await import('electron-updater')` produced a namespace with no `autoUpdater` export — only
  `.default.autoUpdater` — and destructuring it yielded `undefined`. The first line of setup threw
  `TypeError: Cannot set properties of undefined (setting 'autoDownload')` into a `catch` that
  silently latched notify-only mode for the whole session. Every packaged build from v0.3.4 to
  v0.3.6 could therefore only ever offer "open the releases page". Invisible in development,
  because the whole path sits behind `app.isPackaged`.
- **Updater failures are no longer swallowed.** Every error is emitted to the renderer *and*
  appended to `updater.log` in the app's data folder. The old `catch` discarded the message, which
  is precisely why the bug above survived three releases.
- **A single blip no longer disables updates for the session.** The notify-only downgrade is
  per-check now, not a permanent latch, and a re-check can never clobber an already-staged update.

### Added
- **The toolbar version is an update control.** Next to the logo it shows `checking…`,
  `vX.Y.Z ready to install` (click to download), live download progress, and **restart to update**
  (click to apply). With nothing pending, a click runs a manual check — the app previously only
  checked 30 seconds after launch and then every six hours, with no way to ask.
- **`update-available` and `download-progress` are surfaced**, so a multi-minute download is
  visible instead of looking like nothing happened. New `update:download` and `update:current` IPC:
  one-click download, and a reloaded window pulls the current state instead of waiting for the next
  tick.
- **9 tests** over the update state model (`src/shared/updateState.ts`), covering the rule that bit
  here — a re-check must never wipe a staged "restart to update" — and that the underlying error
  reaches the UI.

### Changed
- **Website, README and release notes trimmed.** The landing page drops the demo-video section and
  dark mode; the README's 48-row feature table becomes a scannable grouped list; `RELEASE.md` leads
  with the current release instead of stacking every prior one in full.

> **Upgrading from v0.3.5 or v0.3.6?** Those builds carry the broken updater and cannot fetch this
> fix themselves — install v0.3.7 manually once. From v0.3.7 onward, updates arrive on their own.

## [0.3.6] — 2026-08-08

**A machine with nothing installed on it can now run agents.**
Every fix in this release is about the same failure: the app assumed the user's machine
already had things on it — a shell to expand `~`, a `node` on PATH, an npm to install
with — and when it didn't, agents died with a bare exit code and no explanation. Plus a
long-standing office bug where the floor went blank and never came back.

### Fixed
- **`~/dev/foo` no longer fails with "cwd does not exist".** Only a shell expands `~`;
  Node treats it as a literal directory, so a typed `~/…` path failed every existence
  check and the agent never spawned. `~` is now expanded once at ingestion, so the
  registry only ever stores an absolute cwd — which also repairs existing `~` entries
  that had been reading as "not absolute" forever.
- **Hooks stopped silently dying with exit 127.** Agent CLIs run hooks through `sh -c`
  with a bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin` — nvm's node isn't there, so every
  hook payload was lost: no live status, no Stop→inbox drain, no session ids. Every hook
  shim now runs under the Node the app already bundles.
- **`node` is on every agent's PATH.** An MCP server declared as `node ./server.js`, a
  provider CLI that shells out, a `.cjs` an agent wrote itself — all died with 127 on a
  machine with no system node. The bundled runtime is now *appended* to the agent's PATH,
  never prepended, so anyone with their own node keeps their own version.
- **The office floor comes back after losing its GPU context.** Chromium caps live WebGL
  contexts and silently evicts the oldest — always the office, since it starts first,
  once enough agent terminals are open. Pixi reported nothing, so the floor simply went
  blank until you restarted the app. It now detects the loss and rebuilds the scene.
- **God no longer messages agents that no longer exist.** A live roster of the floor is
  pushed into the orchestrator's context on session start and on every prompt, instead of
  relying on it to re-read `fleet.json` — which is why it went stale across restarts.

### Added
- **Node and npm install themselves when they're missing.** Selecting an engine on a
  machine with no Node used to print `npm install -g …` and run it anyway, so the user
  watched `npm: command not found` scroll past. The app now fetches the latest Node LTS
  straight from nodejs.org, verifies it against the official `SHASUMS256.txt` before
  anything executes, installs it visibly in that agent's terminal, and then installs the
  CLI. If you already have Node 20 or newer, it is left completely alone.
- **An honest dead end instead of a doomed command.** When no installer can succeed, the
  banner names the missing piece and runs nothing at all.

## [0.3.5] — 2026-08-06

**The queue always has an escape hatch, and the app updates itself for the first time.**
A fast-follow to 0.3.4: one real workflow fix, a sidebar polish pass, and the first
release your installed app can pick up on its own — 0.3.4 installs get the
"v0.3.5 downloaded — Restart to update" toast instead of a trip to the website.

### Fixed
- **Queued messages are never stuck again.** Pausing floor-wide auto-delivery (the
  Command Center switch) used to hold every queued message with no explanation and no
  manual override. Each queued row now grows a **send now** link while the floor is
  paused: it moves that message to the front and bypasses *only* the pause gate —
  idle/draft/picker safety and delivery acknowledgement all still apply, so it types in
  the moment the terminal is genuinely free ("sending when free…" until then). The
  composer also says why nothing is moving: "held — delivery paused floor-wide", with
  the full story (and where to resume) on hover.

### Changed
- **Compact Command Center header.** At sidebar width the old header wrapped its
  display-font title onto three lines, stacked "runs the floor" word-per-line, and let
  the two wide toolbar buttons crush everything else. Now: single-line **COMMAND
  CENTER** title + "Michael runs the floor" subtitle (both ellipsize), and the floor
  delivery toggle compressed to ▶ `auto` / ⏸ `paused` with the full explanation in its
  tooltip. The queue header's "clear all" no longer wraps either.

### Notes
- **First auto-updated release.** 0.3.4 introduced the updater; 0.3.5 is the first
  version it delivers. Running 0.3.4 apps download this in the background and prompt
  "Restart to update" (never restarting on their own). 0.3.3 and older have no updater —
  grab this one from [munderdiffl.in](https://munderdiffl.in) and you're on the train.

## [0.3.4] — 2026-08-06

**The queue you can trust, a Michael who actually knows the floor, and an IDE that shows
you everything.** A community release: the headline terminal/queue/roster reliability wave
is by [@gts-47](https://github.com/gts-47) (Vyapak Goyal), with major fixes by
[@qschmick](https://github.com/qschmick) ([#110](https://github.com/chaitanyagiri/munder-difflin/pull/110),
[#111](https://github.com/chaitanyagiri/munder-difflin/pull/111),
[#112](https://github.com/chaitanyagiri/munder-difflin/pull/112),
[#114](https://github.com/chaitanyagiri/munder-difflin/pull/114)). Plus four new
first-party features — **voice Michael with live floor context + full app control**,
**markdown previews** (IDE and ⌘-click in any terminal), **git history / branch compare /
safe checkout** in the IDE, and a **redesigned six-tab Settings** — alongside **xAI Grok
and Kimi Code as first-class engines**, **auto-update from GitHub releases**, a
**professional type + color recalibration with full-app dark mode**, and a **scheduled
auto-compact switch (default off)**.

### Added (v0.3.4 feature wave)
- **Talk mode grows up: live context + full control.** Michael's voice session now opens
  with a compact per-agent floor snapshot (status, engine, context fill, breaker, inbox,
  in-flight tasks) and receives silent "(Floor update: …)" notes as things change mid-call
  — most "what's happening" questions need zero look-ups. New read tools: `get_floor_state`
  (precise live-floor JSON) and `get_app_info` (app version + release notes — "what's new
  in this version?" finally has an answer). New voice verbs behind the same safety spine:
  **resume** (the missing undo for pause/halt), auto-delivery pause/resume, tool gating,
  delete task, archive/unarchive, **clear an agent's context** (queued through every
  delivery gate; allowed on god behind confirm), **create schedules**, and **change
  settings** from a strict main-side allowlist (secrets and dangerous keys refused
  outright; behavior-changing keys echo old→new and require the distinct confirm word).
  Model bumped to gpt-realtime-2.1.
- **Markdown previews everywhere agents write them.** Markdown files in the IDE get a
  **code | split | preview** switch with live re-render as you type; **⌘-click any `.md`
  path an agent prints in its terminal** to open a rendered preview instantly (edit toggle
  + "open in IDE" escalation included). Rendering is safe by construction for untrusted
  agent output — no raw-HTML pipeline exists, links never navigate the app, and remote
  images stay blocked.
- **Git time-machine in the IDE.** The left rail becomes **CHANGES · HISTORY · COMPARE**:
  a clickable commit graph (topologically ordered, all worktree branches, paginated) where
  picking a commit lists its files and opens per-file Monaco diffs; branch compare with
  ahead/behind counts and PR-style or literal modes; and **guarded checkout** — jump to
  any commit or branch, refused automatically when the tree is dirty or an agent is
  actively working in it. The slim git status panel also returns as a per-agent sidebar tab.
- **Settings, redesigned into six tabs** — General · Agents & Models · Autonomy & Budgets ·
  Connections · Voice · Memory & Knowledge. The default agent model, autonomy mode,
  keep-Mac-awake, explain-things-simply, and the full circuit breaker (hard-stop included)
  all get real controls for the first time; dead display-only rows are gone; Danger Zone
  became a red row in General. Plus config truth fixes: Knowledge Graph genuinely defaults
  off, and the Free Flow toggle no longer shows OFF while the feature is on.

### Added
- **Auto-update.** Packaged builds check GitHub releases on boot and every ~6 hours, download the new
  version in the background, and show a small "restart to update" toast — installation is always your
  click; the app never restarts on its own. Installs that can't self-update (the Windows portable exe)
  get a notify-only toast linking the release page. Settings → General → **Auto-update** turns the
  whole thing off. (Auto-update starts working for users **on 0.3.4+**; 0.3.3 and earlier have no
  updater — grab this release from the site once more.)
- **xAI Grok, a first-class agent engine** (`grok`) — worker *and* orchestrator-eligible. Grok's
  lifecycle events are Claude-compatible but camelCase on the wire; an AGENT_ID-scoped hook adapter
  (`installGrokHooks`) normalizes them into the hive's contract, so live status, guarded inbox
  delivery, and operator gates all work. `grok [PROMPT]` takes the protocol positionally and
  `--resume` continues a session. *(gts-47)*
- **Kimi Code engine** (`kimi`) — spawn Kimi workers with `--auto` autonomy and the K3/K2.7 model
  aliases. No hook bridge yet, so routed mail bounces to the god rather than silently dropping. *(gts-47)*
- **Scheduled auto-compact switch — default OFF.** The dedicated compact-maintenance schedule (v0.3.2)
  now ships disabled: scheduled `/compact` is opt-in. Flip it in Settings → General → **Scheduled
  auto-compact** or the Schedules tab (which keeps its interval picker and its warning when off).
  Existing installs keep whatever state they already chose. Scheduled compaction is now also
  **provider-aware** — each engine gets its own compact command instead of Claude's only. *(founder decision + gts-47)*
- **Fullscreen agent roster rail.** The horizontal tab bar ran out of room past a handful of agents and hid the operator controls; it's replaced by a left rail — `+ agent` pinned at the top, god agents ungrouped above everything, workers bucketed under repository headers, restore-team and its dismiss chips pinned at the bottom. An isolated agent's cwd is its own git worktree, so a new `mainRepoRoot` helper follows a linked worktree back to its main checkout (cached per cwd) and groups key on the absolute repo root, so two checkouts with the same name stay separate. Notes render on the row (one line per bullet) instead of behind a hover popover, the note editor becomes a textarea so Enter makes a new bullet instead of dropping every bullet but the first, pause/halt/steer come back in fullscreen, god agents render the full Command Center, and drag-to-reorder carries over (confined to an agent's own repository group). The destructive kill button is gone.
- **`typing` badge — see why a queue is held.** A message queue held by your own unsent text on an agent's prompt used to look identical to an idle agent with nothing to do. Agent cards and the fullscreen roster now show a **"your draft"** badge whenever you have unsubmitted text on that agent's prompt. It's derived at render from the same check the delivery gate uses, so the badge can never disagree with the reason nothing is being delivered.
- **[`docs/message-queue.md`](./docs/message-queue.md)** — the delivery contract: who may type into an agent's terminal, when, and what automation is never allowed to do to your text.
- **Remote Control sessions are named after the agent** ([#81](https://github.com/chaitanyagiri/munder-difflin/pull/81)). claude.ai / the mobile app now shows "Michael", "Jim", … instead of `<hostname>-<random>`, so a floor full of RC sessions is finally tellable-apart. *(gts-47)*
- **Roster shared between dev and a packaged build.** The roster (agents + notes + queues + selection) mirrors to a file beside the hive (`src/main/roster.ts`), so the dev build and the installed app see the same team; localStorage remains the per-origin fallback. Restore-team also runs **in parallel**, fires **on open**, and each restorable agent gets its own ✕ dismiss. *(gts-47)*
- **Fable 5 + Sonnet 5** in the Claude model picker (Fable 5 is the new default model). The two "default" entries — the harness's configured default vs the CLI's own — are now labeled distinctly in every picker, and every Claude option names a real model. *(gts-47)*
- **New test suites** — queue delivery, terminal automation + recovery, roster persistence, provider config/automation, codex remote, agent env, and PID release (`npm run test:focused` + `test/proc-kill.test.cjs`). *(gts-47, qschmick)*

### Changed
- **One gate for every automatic writer.** The queue kept breaking because two loops each decided for themselves when it was safe to type into a terminal. The inbox-wake nudge now enqueues like scheduled `/compact` already did, so a single drain loop owns every "is this terminal free?" decision — idle, off cooldown, past boot grace, delivery not paused, no user draft in the way.
- **Automation never destroys or closes what you own.** A draft block lasts half an hour rather than a minute, a picker block half an hour rather than three minutes, and when either expires delivery simply types *after* whatever is on the line (the two fuse into one prompt). Wiping the line first, and sending Escape at an open picker, are both gone — deleting text is worse than garbling one prompt, and we can't verify that Escape closed anything. Both keys remain on the composer's own button, where you asked for them.
- **Terminal zoom scales the whole pane.** Cmd +/- moved out of `PtyTerminalView` into a shared subscribable module, so it now scales the message composer and the roster along with the terminal instead of leaving them pinned at sizes tuned for a 14" display.
- **Changing an agent's model within the same provider resumes its session** instead of starting fresh (best-effort — an agent with no recorded session still gets its model changed). The Command Center picker is now **cross-provider** (switch an agent between engines from one dropdown).
- **Codex resume actually resumes.** Codex has no `--resume` flag — it resumes via the `codex resume` subcommand — and its rollout transcript + sqlite index live together in a per-agent `CODEX_HOME`. Respawns now use the subcommand, and resuming by a pasted session id points `CODEX_HOME` at the agent home whose state DB actually indexes that session (a stray rollout copy without an index can't be opened). Codex workers also get **Codex Remote**: the app-server daemon is started under the agent's isolated home so the thread shows up in ChatGPT mobile. *(gts-47)*
- **Restore team runs in parallel** and the login-shell capture is memoised, so rebuilding a roster no longer serialises one shell probe per agent. Agents are added in roster order rather than completion order.

### Fixed
- **Blank terminal pane where typing does nothing.** Three causes, which is why every single-cause fix only half-worked. (a) WebGL is now a lease taken on attach and released on detach — a browser allows only ~16 live contexts and silently discards the oldest past that cap, so restoring a team blew the cap and Chromium killed a background terminal's renderer while its pty, buffer and subscription stayed healthy. (b) `requestInitialPtyRedraw` latches only once the redraw actually succeeds, instead of burning the terminal's one chance on a failed fire-and-forget IPC. (c) The needs-repaint marker is cleared only after the refresh returns, so a throw no longer discards the last record that the terminal needed repainting.
- **Message queue silently stopped delivering to an agent.** (a) Only a *bare* command opens a picker — `/model` prompts you to choose, `/model sonnet` applies the argument and returns to the prompt; first-token matching latched the block on both and the submitting Enter couldn't clear it. (b) The picker block now expires like the draft block does, so a picker closed in a way we can't observe no longer wedges the queue for the rest of the session. (c) `lineBuf` moved onto the pool entry and is reset everywhere `inputDirty` is — as a closure variable it survived a draft clear, so the next keystroke recomputed the block from text that had just been deleted.
- **Phantom drafts blocked delivery against text that didn't exist.** `inputDirty` is inferred by counting keystrokes, and a TUI that swallows keys for its own UI leaves it set while the prompt is visibly empty. The prompt is now read from xterm's rendered buffer (cursor row, prompt chrome stripped) — deliberately one-directional: the screen can only *clear* a phantom draft, never invent one, because being wrong the other way would type over something you really wrote.
- **A queued message could be typed into an open picker and acked as delivered.** Clearing the input line no longer clears the picker latch — Ctrl-U kills the input line, it does not close a menu — so automation is no longer told the prompt is free while a picker still owns it.
- **A model or command change died on reload.** `updateAgent` now persists when a durable field changes (volatile run-state fields — status, action, progress, context counters — still skip the write, so a burst of terminal output doesn't rewrite storage).
- **The roster stopped spawning `git rev-parse` on every chunk of terminal output** — failed and in-flight repo lookups are cached, so an agent outside a repo is looked up once.
- **Killed processes actually die** ([#110](https://github.com/chaitanyagiri/munder-difflin/pull/110)). Every explicit kill was a bare node-pty `proc.kill()` — one SIGHUP to the direct child only, so a TUI that traps SIGHUP lived on and its children (MCP servers, helper daemons) reparented to PID 1 and kept running for the machine's uptime. Every kill path now routes through `ensureKilled`: a grace signal, then SIGKILL of the whole process group (POSIX) / `taskkill /T /F` (Windows). *(qschmick)*
- **Circuit-breaker false-positive storm on idle/compacting agents** ([#109](https://github.com/chaitanyagiri/munder-difflin/issues/109) → [#112](https://github.com/chaitanyagiri/munder-difflin/pull/112)). Compaction and inbox-ack token bursts no longer read as looping. *(qschmick)*
- **Shell-capture fencing.** The interactive login shell used for PATH/`which` capture runs the user's rc files, which are free to print (zsh's "Restored session: …" plugin chatter was being prepended to every agent's PATH). Capture output is now fenced between markers, with a multi-line sanity check before a PATH is trusted. *(gts-47)*
- **Fullscreen surfaces notes and modals** (they stacked under the overlay); **an un-echoed keystroke no longer reads as an empty prompt**; **expired automation blocks are acted on** instead of typed through. *(gts-47)*

### Performance
- **~350× faster warm usage reads** — an incremental per-file transcript cache replaces re-reading every transcript on each poll ([#111](https://github.com/chaitanyagiri/munder-difflin/pull/111)). *(qschmick)*
- **Spawns stopped freezing the app.** Command resolution is memoized (with on-disk revalidation) and the login-shell PATH is captured once per session — each interactive-shell launch cost ~1s of blocked main thread, paid twice per spawn, ×N on a team restore ([#114](https://github.com/chaitanyagiri/munder-difflin/pull/114) + gts-47's equivalent, merged). *(qschmick + gts-47)*

## [0.3.3] — 2026-07-03

**An IDE on the floor, and a seventh engine.** Two headliners: a **built-in Monaco IDE** — the
VS Code editor engine in a full-window overlay, with a git CHANGES rail, side-by-side diffs vs
HEAD, a file tree, editor tabs, and Cmd/Ctrl+S save — and **GitHub Copilot CLI** as a first-class
agent engine, the project's **first community-contributed provider**
([PR #101](https://github.com/chaitanyagiri/munder-difflin/pull/101) by
[@anxkhn](https://github.com/anxkhn)).

### Added
- **Built-in Monaco IDE panel.** A title-bar **IDE** button toggles a full-window IDE overlay
  (matching the existing fullscreen-overlay pattern — the office floor, terminals, and voice UX are
  untouched). Left rail: a **git CHANGES list** (click a file → read-only **side-by-side diff vs
  HEAD**) plus the reused workspace **file tree** (click → edit). Right: **editor tabs** with
  dirty-state dots, save, and close; **Cmd/Ctrl+S** saves the active tab. The workspace root
  snapshots from the selected/god/first agent cwd. Monaco is **fully self-hosted** —
  electron-vite-safe bootstrap with bundled `?worker` imports and `loader.config({ monaco })`, no
  CDN — themed to the harness's light palette, and **all fs/git access goes through main-process
  IPC** (`git:diff` + preload bridge; the renderer holds no fs/git access)
  (`src/renderer/src/ide/*`, `src/main/git.ts`).
- **GitHub Copilot CLI agent engine** (`copilot`, npm `@github/copilot`) — community-contributed.
  Registered as a provider preset driven in Copilot's documented non-interactive **print mode**:
  `copilot -p "<prompt>" -s --allow-all-tools --no-ask-user [--model <id>]`, with the auto-approval
  flags **gated by the floor auto-mode toggle** like every other engine. Includes a
  **`COPILOT_MODELS` picker** (Claude Sonnet 4.5 default · GPT-5.4 · auto), `--resume` session
  continuity (best-effort), voice-hire (`spawn`) support, binary inference for pasted commands, and
  the official `npm install -g @github/copilot` offered by the missing-CLI installer. Non-hiveAware
  by design: print mode exits per turn and exposes no hook bridge, so `canReceiveInbox` is `false`
  and routed mail bounces to the GOD orchestrator instead of silently dropping
  (`src/shared/agentProvider.ts`, PR #101 — thanks [@anxkhn](https://github.com/anxkhn)).
- **Agent-provider registry test.** A self-contained, framework-free test
  (`node test/agent-provider.test.cjs`) transpiles the shared registry and asserts provider
  selection, the copilot command shape, model/resume passthrough, and codex non-regression.

### Fixed
- **IDE: no silent loss of edits typed during an in-flight save.** Keystrokes entered while a save
  was still writing can no longer be dropped when the save completes.

## [0.3.2] — 2026-06-27

**Talk to Michael.** The headline is **Realtime Michael** — a low-latency **voice channel to the
GOD orchestrator**, running alongside the async terminal floor. Press **Talk**, and Michael listens,
answers, and *acts* in real time: he reads the hive (tasks, board, memory, agents, activity) and —
behind spoken **echo-back confirmation** for anything destructive — creates and assigns work,
dispatches agents, spawns and kills workers, and steers the floor, all attributed to a distinct
**michael-voice** actor that pings the GOD terminal. He greets you on connect, **speaks task
completions the moment they land** ("respond when done"), and runs under a live cost meter with a
hard spend cap and an idle auto-disconnect. It's **bring-your-own OpenAI key**: the key is decrypted
**main-only**, minted into short-lived ephemeral session tokens, and never reaches the renderer. Plus
**Slack hardening** (proactive posting off by default; no sends without an explicit thread), a
dedicated **auto-compact** maintenance schedule decoupled from missions, and **per-agent environment
metadata**.

> **Live verification note.** The realtime voice loop is **human-verified end-to-end** on a real
> OpenAI key — connect → mic → Michael answers via the read tools, and the full destructive action
> path (spoken echo-back confirm → spawn / kill / dispatch → the worker appears on the floor →
> completion spoken back) was exercised live. It requires **your own OpenAI key with Realtime API
> access**; without one the **Talk** button stays visibly disabled with a "needs OpenAI key" cue.

### Added
- **Realtime Michael — talk to the GOD orchestrator by voice.** A new low-latency realtime channel
  (OpenAI Realtime API over WebRTC) sits next to the async terminal. A **Talk** toggle (on Michael's
  card and in any fullscreen terminal) opens a mic session with EC/NS/AGC, semantic-VAD turn-taking +
  barge-in, and a device picker for both microphone and speaker. Michael runs his own persona and
  answers in a natural voice, with an `Off → Connecting → Listening → Responding → Working` state
  machine surfaced live on his card (`src/renderer/src/realtime/*`, `src/main/realtime.ts`,
  `RealtimeMichaelToggle.tsx`).
- **BYOK ephemeral-token mint.** The voice session authenticates with a **short-lived ephemeral
  client secret** minted main-side from your stored OpenAI key — the real key is decrypted main-only
  and never crosses IPC. The renderer's CSP allows the WebRTC SDP exchange to reach `api.openai.com`
  while keeping everything else locked down (`src/main/realtime.ts`, renderer `index.html` CSP).
- **Voice action set with tiered echo-back confirmation.** Michael can *do* things by voice — read
  tools (tasks / board / memory / agents / activity / cost) plus the full action set: create and
  assign tasks, dispatch agents, pause / steer / halt, spawn / hire, kill, and edit schedules. Every
  **destructive** verb is gated behind a spoken **echo-back confirmation** (a distinct confirm token,
  never a bare "yes"), with hard refusals for killing the GOD agent or targeting all agents at once
  (`src/renderer/src/realtime/actions.ts`, `src/main/realtimeActions.ts`).
- **"Respond when done" completion loop.** Voice-dispatched work reports back on its own: a
  main-process completion watcher detects when a dispatched task finishes (card → done or a done
  reply in the inbox) and **proactively pushes the event into the live session so Michael speaks it
  unprompted**, while a `CompletionToast` shows it on screen. If the session is closed, completions
  queue to a desktop notification and a "completions since last session" warm-start; a `wait_for`
  tool covers the block-until-done case (`src/main/realtimeCompletionWatcher.ts`,
  `CompletionToast.tsx`).
- **michael-voice as a distinct actor.** Actions taken by voice are attributed to a separate
  **michael-voice** identity in messages, the board, and the activity log, and notify the GOD PTY —
  so a voice-driven dispatch is auditable and never silently impersonates a worker.
- **Cost guard + idle auto-disconnect for voice sessions.** A live session cost HUD by the Talk
  toggle, a configurable **spend cap** that auto-disconnects when hit, and a configurable **idle
  auto-disconnect** (default 3 min, 30 s–10 min or Off) so a forgotten-open mic can't run up a bill
  (`src/renderer/src/realtime/cost*`, **Settings → AI Engines**).
- **Greeting on connect.** When a session goes live, Michael opens with a warm, rotating greeting
  ("Hi, what's up?", "Hey, how's it going?", …) instead of waiting in silence — best-effort and
  guarded so a not-yet-ready data channel never blocks a successful connect.
- **Conversational read-layer.** The voice read tools were reworked to actually answer hive
  questions: `get_memory` no longer dead-ends, and new agent/board tools plus an expanded persona let
  Michael talk through roster, tasks, and floor state naturally.
- **Voice read-layer over hive messages (read/brief-only).** Realtime Michael can now read message
  *content*, not just metadata: a `get_messages` tool returns a **full message by id, one mailbox, or
  the latest across the floor** to brief the operator. **All redaction is main-side** —
  `voiceMessages()` runs every `subject`/`body` through `redactSecrets()` before the result leaves
  the main process, so the renderer/voice layer only ever receives already-redacted bodies (no
  provider / Slack / GitHub / AWS / Google key, JWT, PEM private-key block, or `Bearer` token can
  leak) and holds **zero** redaction policy. Read-only: it adds no write/mutate path — voice writes
  still go through the separate confirm-gated action spine (`src/main/hive.ts` `voiceMessages` +
  `redactSecrets`, `src/renderer/src/realtime/{tools.ts,VOICE-MESSAGE-ACCESS.md}`,
  `test/voice-messages.test.cjs`).
- **Talk reachable from any fullscreen terminal.** The Talk toggle is no longer Michael-only chrome —
  it's reachable in any fullscreen terminal view (the toggle is global/session state, so it's correct
  everywhere), while the per-session cost HUD stays Michael-only (`FullscreenTerminal.tsx`).
- **OpenAI Realtime key — documented and gated.** **Settings → AI Engines** now documents the
  **OpenAI Realtime key** as its own requirement (the same OpenAI provider key, distinct from your
  Anthropic key; main mints a short-lived token from it per session). The Talk button shows a live
  enabled/disabled status and an inline **"needs OpenAI key"** cue when none is set, so connecting
  never lands on a silently-dead button (`RealtimeMichaelToggle.tsx`, `SettingsModal.tsx`,
  `AiEnginesSettings.tsx`).
- **Dedicated auto-compact maintenance schedule.** Auto-compaction is now a **persistent,
  configurable maintenance mission** of its own, decoupled from the standup mission it used to ride
  on (so editing standups can't silently drop it). It reappears disabled rather than vanishing, with
  a mandatory warning and a configurable interval in the **Schedules** tab, plus a migration
  (`src/main/schedules*`, `SchedulesTab`).
- **Per-agent environment metadata + cwd guard.** Each agent now carries queryable environment
  metadata with a working-directory validity guard, and a new agent-env query tool (`src/main/hive.ts`).

### Changed
- **"Voice" is now "Talk".** The voice feature is renamed **Talk** throughout, with a redesigned
  navigation: the GOD card pops with a dedicated **Talk** line, and the worker nav cards are
  compacted to make room (`src/renderer/src/components/*`).
- **Robust voice task-matching (findCard).** Resolving a task by voice is now tolerant of
  hyphens/punctuation, phrasing, and truncation: both the spoken phrase and the stored title are
  normalized, candidates are **scored** (exact / prefix / token-coverage / substring), and close
  matches trigger a spoken **"which one?"** disambiguation instead of silently mutating the wrong card
  (`src/main/realtimeActions.ts`, `test/realtime-findcard.test.cjs`).

### Fixed
- **Fullscreen agent modal now opens above the fullscreen view.** The Add-Agent modal launched from
  the in-fullscreen "+ agent" button rendered *behind* the fullscreen terminal (z-index 100 vs 250)
  and was non-interactive. It's lifted to the dialog tier (300) so it's on top and clickable, and the
  fullscreen Esc handler now closes the modal first instead of exiting fullscreen underneath it
  (`AddAgentModal.tsx`, `FullscreenTerminal.tsx`).
- **Voice `get_memory` no longer dead-ends.** The conversational read tools were fixed so memory
  lookups return usable answers instead of stalling the turn.

### Security
- **BYOK voice secret invariant.** The real OpenAI key is encrypted at rest and decrypted
  **main-only**; the renderer only ever sees a **short-lived ephemeral client secret** minted per
  session. The key never crosses IPC and is never logged. The voice read-layer reports **tokens, not
  dollars** (de-monetized chrome), and every destructive voice action is held behind spoken echo-back
  confirmation with hard refusals for killing the GOD agent or targeting all agents at once.
- **Slack: proactive posting off by default + explicit-thread guard.** App/voice Slack sends are now
  **off by default** behind a config flag + Settings toggle, and a request with no explicit
  channel+thread is **refused** rather than guessed — closing an unattended-broadcast path
  (`src/main/slack.ts`, Settings).

## [0.3.1] — 2026-06-22

Three more coding CLIs join the floor — **OpenCode**, **Crush**, and **pi.dev** — each usable as a
worker *and* as Michael, with **bring-your-own keys + local LLMs**. Plus two reliability fixes: the
sleep-frozen message router and Codex workers' filesystem permissions.

> **Live verification note.** The three engines are wired end-to-end and selectable as god, and
> their architecture (preset + bridge + payload contract) was reviewed line-by-line. Their bridges'
> *runtime* behavior needs real model calls, so the following are **on-device checks pending BYOK
> keys / a local LLM** (not runtime-proven here):
> 1. each bridge's **turn-end signal** actually fires — OpenCode `session.idle`, pi `agent_end`,
>    Crush's proxy-synthesized `Stop` — flipping the agent to *idle*;
> 2. **OpenCode local-LLM** happy path: pick `local/<id>` with a base-URL set and confirm a turn
>    completes (the injected config now registers the *selected* model id);
> 3. **Crush** routes through the proxy on an OpenAI-wire model (the default god is now
>    `openai/gpt-4o`) and Crush honors the partial `base_url` override;
> 4. the **auto-mode gate** holds (no `permission:allow` / `--yolo` when the floor toggle is off).
>
> Crucially, mail delivery does **not** depend on those signals: a new **provider-agnostic
> PTY-quiescence idle fallback** flips any silent-but-pinned-`working` agent to idle, so the
> provider-agnostic idle inbox-wake nudge drains a god even if a bridge's turn-end signal never
> fires. That backstop is the safety net under shipping all three as `canReceiveInbox:true`.

### Added
- **Three new selectable engines: OpenCode · Crush · pi.dev.** Each lands as a declarative
  `AgentProviderPreset` and appears automatically in the Add-Agent picker (worker) and the god
  engine picker (orchestrator). Each gets a **bridge** for live status + turn-end inbox-drain:

  | Engine | Identity | Bridge | Notes |
  |---|---|---|---|
  | **OpenCode** | `opencode` (anomalyco/opencode, TS) | **native plugin** (`session.idle`) | bundled per-agent plugin; no traffic interception; auto-approve via gated `OPENCODE_CONFIG_CONTENT` |
  | **Crush** | `crush` (charmbracelet, Go) | **proxy** (qwen-tier) | per-agent `CRUSH_GLOBAL_CONFIG` routes traffic through the loopback sidecar (Crush has no base-URL env) |
  | **pi.dev** | `pi` (earendil-works) | **hooks** (bundled extension) | `pi.on(event)` → HIVE_SOCK; extension auto-approves tools only when the floor is in auto mode |

- **BYOK + local-LLM config UI (Settings → AI Engines).** A new per-provider config surface: API
  keys for the backend model-providers (Anthropic / OpenAI / Google / OpenRouter / Groq) stored
  **write-only** in the encrypted secret broker (never read back to the renderer; materialized
  main-only at spawn), plus per-engine **local base-URL** + default-model fields
  (`HarnessConfig.providerBaseUrls` / `providerDefaultModels`). Pi/OpenCode/Crush/Qwen pick up the
  keys + endpoints at spawn; auto-mode stays gated behind the floor toggle, and each engine runs
  unsandboxed in auto mode (surfaced as a caveat).
- **Provider-agnostic idle backstop (PTY-quiescence fallback).** A floor-wide check flips any agent
  pinned `working` with no terminal output for a short window back to *idle* — so the idle
  inbox-wake nudge can always drain a non-Claude god even if its bridge's turn-end signal (Stop /
  `session.idle` / `agent_end`) never fires. This is the safety net under shipping all three engines
  as god-eligible (`canReceiveInbox:true`) while their bridges await on-device verification
  (`src/renderer/src/hooks/useHive.ts`).

### Fixed
- **Codex hive workers get full filesystem + auto-approval from spawn (parity with Claude).** A Codex-engine agent in auto mode launched with `-a never -s workspace-write`, whose sandbox scopes writes to the PTY cwd (the user's project). But a hive worker must also write to its agent folder at `<harnessHome>/hive/agents/<id>/` (move `inbox/` → `.done/`, append `memory.md`, drop outbox JSON, write deliverables) — a **different path tree from cwd**, which `workspace-write` blocked. So a freshly spawned Codex worker couldn't complete HIVE PROTOCOL housekeeping and reported "it does not have permissions … grant write permission to the agent folder." Codex's auto-mode flag is now `--dangerously-bypass-approvals-and-sandbox` — the documented equivalent of Claude's `bypassPermissions` / Antigravity's `--dangerously-skip-permissions` (skip all approval prompts **and** drop the OS sandbox), so a Codex worker has the same filesystem access and auto-approval as a Claude worker from the get-go (`src/shared/agentProvider.ts`; reference/copy updated in `src/shared/codexCommands.ts`, `OnboardingWizard.tsx`, `renderer/store/config.ts`). Claude/agy/antigravity behavior is unchanged.
- **Re-arm the hive message router on wake (god→worker delivery survives sleep).** The outbox→inbox router is a `setInterval` (`hive.routeOnce` every ~1.5s) that, like the always-on beats, freezes during true macOS system sleep. `onSystemResume()` already re-armed the mission scheduler, the fleet/breaker beats, and keep-awake on `powerMonitor` `resume`/`unlock-screen` — but it never re-armed the router. So after a long sleep (e.g. laptop closed overnight) the scheduler→god path recovered while **every agent's outbox silently stopped draining**: god→worker, worker↔worker, and broadcast mail piled up undelivered, and no `message` event was logged. The resume handler now re-arms the router (clear-then-set, idempotent) **and** immediately drains the accumulated backlog instead of waiting for the first post-wake tick; the renderer's idle inbox-wake nudge then wakes each parked recipient once its mail lands (`src/main/index.ts`). Verified by `scripts/verify-keepalive-catchup.mjs` (now also reproduces the pre-fix backlog stall and proves the re-arm + flush).
- **Open-source model quick-picks + local-setup guides in Add-Agent.** Hiring a worker on a local-capable CLI engine (OpenCode/Crush/pi.dev) now shows curated **OSS-model quick-picks** — a **Local** bucket (Mac-runnable Ollama tags: gpt-oss 20B/120B, Qwen3 30B-A3B/Coder, DeepSeek-R1 32B, Mistral Small, GLM-4.7-Flash, Llama 3.3 70B) and a **third-party OSS provider** bucket (BYOK: gpt-oss/Llama via Groq, DeepSeek-V4-Flash, GLM-4.6, Kimi K2.6, Qwen3-Coder via OpenRouter). Picking one fills the engine-correct slug (OpenCode `local/<tag>`, Crush/pi `ollama/<tag>`; provider slugs identical across engines) and rebuilds the command. Slugs are transcribed from a verified catalog — bleeding-edge frontier models are intentionally left out of code defaults. The Add-Agent help line and **Settings → AI Engines** local-setup area now hyperlink two how-to guides (run on open models · set up on a Mac Mini) (`src/shared/ossModels.ts`, `AddAgentModal.tsx`, `AiEnginesSettings.tsx`).
- **Crush no longer dies with `Unknown command` on spawn (the hive protocol now reaches it).** A Crush worker was launched as `crush --model <m> --yolo "You are …(the whole hive protocol)"` — the protocol passed as a positional arg. But bare `crush` is an interactive Bubble Tea TUI on a Cobra root command, which reads the first positional as a **subcommand**, so it aborted with `unknown command "You are…"`; the protocol never reached the model, the worker never learned it was a hive agent, and the PTY died. Crush has no `--prompt` flag and `crush run` is one-shot, so the protocol is now **typed into the TUI** instead: a new preset capability `seedDelivery:'type-into-tui'` makes the spawn drop the positional (`crush [--model m] [--yolo]`) and hand the protocol back as a `seedPrompt`, which the renderer types in as the worker's first turn after a boot-grace — through the **same per-pty write-chain as the inbox-wake nudge**, so the seed and a nudge can never jam onto one line. Covers fresh Crush spawns, restores, and Crush-as-Michael (`src/shared/agentProvider.ts`, `src/main/hive.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/hooks/useHive.ts`, `AddAgentModal.tsx`, `AgentStrip.tsx`, `store.ts`).
- **Auto restart-and-continue after a first-time engine-CLI install (no dead-end).** When an agent's engine binary (OpenCode/Crush/pi.dev/Codex/…) wasn't installed, the missing-CLI short-circuit ran the provider's installer in the PTY, then printed *"click restart & continue to launch the agent"* — but no such button exists for a not-yet-started agent, so the PTY just sat at `process exited (code 0)` and the agent dead-ended. Now, on a **clean install exit**, the PTY-exit handler auto restart-and-continues: it re-runs the *same* spawn into the *same* pty/window (carrying a `noAutoInstall` flag) so the freshly-installed CLI launches with no user click, and the renderer re-arms that terminal in place (clears the "process exited" line, re-enables input) via a new `pty:relaunch` signal. Provider-agnostic (every engine's installer path) and idempotent by construction — `noAutoInstall` guarantees the installer can never fire twice, and providers with no bundled installer (manual-hint-only) are never armed for relaunch. The install banner copy is now honest ("Installed — launching the agent…") (`src/main/index.ts`, `src/main/pty.ts`, `src/preload/index.ts`, `src/renderer/src/components/terminalPool.ts`).

## [0.3.0] — 2026-06-21

A platform release: the floor stops being Claude-shaped. **Selectable agent engines** make
every hire — and Michael himself — a pluggable engine (Claude Code / Antigravity / Codex /
local providers), each with its own **per-hire skills + MCP catalog** behind a consent UI. A
new **integrations registry + loopback secret broker** turns "connect a service" into a
write-only, registry-driven Settings flow. Michael can now **spawn an ephemeral worker straight
from Slack** — reply, then tear it down safely with worktree GC and token caps — surfaced in a
new **Workers tab**. Plus **temporal date-range skills** and a **worker capability catalog**, a
**Provider / Hive picker** in onboarding and add-agent, the **Agent Gallery** (the rebranded
Hiring Fair) with **six off-the-shelf hires**, feature-aware onboarding, and wake-reliability
hardening. Everything from v0.2.8 and earlier is included.

### Added
- **Selectable agent engines + per-hire capabilities.** A new engine abstraction (`agentProvider` + an `mcpCatalog`, mirrored across a 3-file config) makes the runtime behind each agent *pluggable* — Claude Code, Antigravity, Codex, or a **local provider** (a claw/qwen backend proxy bridge with default-MCP merge). Each hire carries its own **manifest** of allowed skills + MCP servers (a default-deny allowlist over the catalog), with **bundled skills** shipped via Electron `extraResources` (`resources/skills` → `<resources>/skills`) and a **consent UI** that surfaces every skill/MCP a hire wants before it can use it — untrusted hire input is reviewed, never auto-granted.
- **Swappable Michael (god) engine.** The orchestrator is no longer hard-wired to one CLI: `useHive` gains an engine-spawn path, Onboarding gains an **engine picker** for Michael, and a **change-engine flow** lets you re-home the god orchestrator onto a different engine without rebuilding the floor.
- **Integrations registry + loopback secret broker.** A declarative **integrations registry** (`src/shared/integrations.ts`) plus a **loopback secret broker** (`src/main/integrationBroker.ts`): secrets are **write-only** (set once, never read back into the renderer) and reached only through the broker over loopback. A **registry-driven Settings UI** (`IntegrationsRegistry`) renders each integration's config form from the spec — conformed to registry spec v1 — and a first wave of **declarative templates** (the canonical schema + initial YC-style templates) ships in the registry. The `integrations:*` surface is exposed to the renderer through a dedicated preload bridge.
- **God-triggered ephemeral Slack worker loop.** Michael can now **spawn an isolated worker directly in response to a Slack request** — the worker does the work, posts its reply back into the thread, and is then **torn down safely**. Lifecycle hardening adds **worktree garbage collection**, **token-cap wiring** per spawned worker, and a **teardown-safety gate** that refuses to auto-discard a worker's *unintegrated* work. The `pty:spawn` IPC handler was refactored into a reusable `spawnAgentCore` that underpins worker spawning, and a new **Workers tab** surfaces live ephemeral workers in the UI.
- **Temporal date-range skills + worker capability catalog.** A family of date-range skills (`today` / `yesterday` / `thisWeek` / `lastWeek` / `thisMonth` / `thisQuarter` / `thisYear` / `lastMonth` / `lastQuarter` / `lastYear` / `last7Days` / `last30Days` … plus an arbitrary-range `temporal` resolver backed by `temporal/when.mjs`) resolve a named window to concrete ISO dates without hand-math. A **worker capability catalog** lets each spawned worker read exactly which skills and brokered integrations it has and how to call them.
- **Provider / Hive picker UI.** A new `HivePicker` component plus a `ProviderLogo` set (real provider logos) appear in **onboarding** and the **add-agent** flow, so choosing the engine/provider for a hire is a first-class, visual step instead of a free-text command.
- **Agent Gallery + six off-the-shelf hires.** The community gallery is rebranded from *The Hiring Fair* to the **Agent Gallery**, and ships **six ready-made, off-the-shelf hires** you can browse, review, and spawn.
- **Feature-aware onboarding + a permissions & reliability step.** First-run onboarding now adapts to the features you have available and adds an explicit permissions & reliability step.
- **Visible engine-CLI installer.** When the engine binary for a chosen provider is missing, the installer now runs **visibly** instead of failing silently, so a first-time setup self-heals.

### Changed
- **The Hiring Fair → Agent Gallery.** The gallery is renamed throughout (landing page, in-app links, copy) to *Agent Gallery*; existing hire links and the `/hires/` path continue to work.
- **Add-Agent config IA rework + Command Center UX fixes.** The Add-Agent modal's configuration is reorganized around the new engine/capability model, with assorted Command Center UX cleanups.
- **VDE prototype (experimental).** An experimental Virtual Desktop Environment prototype lands behind the scenes, with a Groq chat-completion module (`src/main/groq.ts`) powering its AI assist.

### Fixed
- **Orchestrator delegates opportunistically to existing agents.** Michael now checks the live roster (active agents in `registry.json` + their state in `fleet.json`) before spawning, and prefers routing a task to an existing agent that already fits — above all when the request names one ("ask Pam…", "have Jim…") — instead of reflexively creating a new agent; he only spawns a fresh one when no existing agent is a sensible fit, and says that he checked. Encoded in both the floor orchestrator prompt and the Slack autonomous-request protocol (`src/main/hive.ts`, `src/main/index.ts`).
- **Auto-revive wedged terminals on wake.** A terminal that wedged while the machine slept is now detected and auto-revived when the machine wakes, instead of sitting dead until manually restarted.
- **Catch up missed schedules on wake (power keep-alive hardening).** Scheduled missions whose fire time elapsed while the machine was asleep are now caught up on wake rather than silently skipped (verified by `scripts/verify-keepalive-catchup.mjs`).
- **Worker stale-done guard.** A worker is now released only on a `done` authored *after* it was spawned, so a stale `done` from a prior life can no longer prematurely release or tear down a live worker.
- **Floor: "add agent" button stays on one line.** The add-agent button no longer wraps as the roster fills.
- **Voice button disabled with a tooltip when the Groq key is missing**, instead of failing on click.

### Security
- **Confined the `integrations:test` probe path.** The connectivity-test path for integrations is now constrained so it can't be turned into a secret-exfiltration or SSRF primitive — a brokered, bounded probe rather than an arbitrary outbound request driven by registry/secret input.

## [0.2.8] — 2026-06-15

A feature release: **shareable hires** — package a role-configured agent as a portable
manifest, share it as a file or host it in a gallery, and import it into any office with one
click. Plus **The Hiring Fair**, a community gallery of ready-made roles, and a hardened,
untrusted-input import pipeline.

### Added
- **Shareable hires (#70, #71).** A portable `munder-difflin/hire@1` JSON manifest describing a role-configured agent — name, sprite, provider, model, command flags, goal, capability tags, token budget. Two import paths, one pipeline: a `munderdifflin://hire?src=<https-manifest-url>` deep link (fetched and validated in the main process, queued, then pulled by the renderer on mount) and an *import hire…* button in the Add-Agent modal that reads a local manifest file. Either way the manifest only **pre-fills** the Add-Agent modal behind an "imported" banner; spawning stays an explicit human click — import never auto-spawns. Protocol registration ships for all three platforms (macOS `open-url`, Windows/Linux single-instance lock + cold-start argv forwarding), and packaged builds register the scheme via `electron-builder.yml`.
- **The Hiring Fair — community gallery** at [munderdiffl.in/hires](https://munderdiffl.in/hires/) (`docs/hires/`, static, no build step, served by the existing GitHub Pages setup). Seed roles drawn from the cast (Pam writes docs, Dwight enforces QA, Jim reviews PRs, Creed audits security, Angela audits the office's own token spend, Stanley does the migrations nobody wants), each with a Claude Code / Antigravity / Codex provider toggle (per-provider variants generated from one base manifest), function filters matching the landing page, and a client-side validator identical to the app's alongside a JSON schema (`docs/hires/spec/`). Model suggestions are data-driven (`docs/hires/models.json`), so new models are a one-line update.

### Security
- **A hire manifest is untrusted input — defense in depth.** No auto-spawn and no executable field: `provider: "custom"` is rejected and the binary always comes from the user's local provider preset. Embedded CLI flags are gated by a **default-deny allowlist** (`SAFE_FLAG_NAMES`) — only known-harmless flags pass, nothing system-prompt/settings-related — replacing an earlier denylist that drifted as each CLI added flags. `model` is constrained to a safe charset (`MODEL_RE`), and a command-line quoter neutralizes `cmd.exe` metacharacters (`& | ^ < > ( ) % !`) on **every** spawn path — closing a Windows command-injection class (PoC `"model":"x&calc"`). The manifest fetch is https-only, manual-redirect with per-hop re-validation (kills redirect SSRF into `127.0.0.1` / `169.254.169.254`, including an IPv6-bracket bypass), streamed with a 64 KB byte cap (no trusting `content-length`), a 10s timeout, and ≤5 hops. The dependency-free validator (`src/shared/hire.ts`) is shared by the main process, the renderer, the gallery (`docs/hires/validator.js`), and the JSON schema, so all four stay in sync.

## [0.2.7] — 2026-06-13

A feature release: talk to your agents with your voice, an opt-in enterprise Knowledge
Graph, multi-window "floors", a richer message composer with file/image attachments, the
groundwork for TV-show office themes, and a redesigned landing page — plus composer and
fullscreen polish.

### Added
- **Free Flow voice dictation → message queue (now on by default).** Hold Option to talk; your speech is transcribed by Groq Whisper (`whisper-large-v3-turbo`) straight into the message composer. Gated on a Groq API key, which is encrypted at rest.
- **Enterprise Knowledge Graph v1 (now on by default).** A multimodal store of your own documents / policies / business context, with a CLI agents can query for ranked passages and full documents — so company-specific facts come from your data instead of guesses.
- **Multi-window "floors" (now on by default).** Open isolated office windows, each with its own set of agents and per-PTY routing.
- **Rich message composer — file & image attachments.** Attach files/images (via a "files" button or paste-to-attach), shown as removable chips above a taller, resizable input; you can send with attachments alone.
- **Restore agent sessions across restart, with Restart & Continue (#78).** Agents reattach their prior Claude conversation after an app restart: Michael resumes his session (the orientation prompt is skipped on a genuine resume), and a restored worker re-enters its *existing* worktree instead of re-isolating, so uncommitted work isn't lost. The recorded session transcript is seeded into the target cwd before `--resume` attaches (and `--resume` is only used when the transcript is actually present, so there are no broken resumes against a missing id), and the pooled terminal soft-resets in place — staying live and typeable across a model change or respawn, redrawn at its real fit-derived grid. A per-agent **Restart & Continue** button respawns the session on the same model with resume to redraw a garbled terminal, and Add Agent gains a "resume session" field that reattaches by session id (auto-filling the folder, falling back to a fresh session if the id isn't found).
- **Drag a file onto a terminal to inject its path (#79).** Dropping a file (an image, etc.) onto an agent's terminal now writes its absolute, shell-escaped path into the session — so Claude Code detects the image path in the prompt and attaches it — instead of Electron navigating to the dropped `file://` URL. Backed by `webUtils.getPathForFile` exposed from preload (Electron 32 removed `File.path`); only file drags are intercepted, so text/selection drags still fall through to xterm.
- **TV-show office themes — infrastructure (behind a flag, off by default).** A theme abstraction (`ThemeConfig` + registry/loader), a Settings theme picker with a destructive switch-flow, and the first themed map (Brooklyn-99 precinct). Ships dark via the `tvShowOffices` flag while the remaining maps land.
- **Live GitHub star count** next to the Star buttons on the landing page.

### Changed
- **Composer redesign.** A full-width input above a single tidy control bar (Delegate · Attach · voice · Send) — no dead space from a stacked side column.
- **Landing page redesign.** Bento layout for the #features and #why sections with new SVG illustrations; the #claude section refreshed for v0.2.7.

### Fixed
- **Fullscreen tab bar no longer clipped.** The fullscreen terminal's tab bar is un-clipped.
- **Slack double-ack (#).** A single Slack message delivered as both `app_mention` and `message.*` is now de-duplicated by `channel:ts`, so it's handled exactly once.

## [0.2.6] — 2026-06-10

A polish + reliability patch: the agent terminal renders correctly the moment it opens,
`npm run dev` no longer crashes on a missing sidecar, a Windows ConPTY crash is guarded,
the wall clock becomes a clickable closing-time control, the ASK ME board reads in the
memory font, and the Slack file download is host-pinned.

### Added
- **The office clock is interactive (#64).** The clock on the wall reads the real time, and clicking it opens the closing-time (graceful shutdown) flow.

### Fixed
- **Terminal no longer renders oversized/clipped when an agent boots.** xterm used to fit before its container had a real size and cached the character-cell metrics from before the web font (VT323) loaded, so the welcome banner overflowed and was clipped until you manually resized. The view now waits for a real size, re-measures and re-rasters the WebGL glyph atlas after the font loads, and lets the `ResizeObserver` drive the first fit — so it fits immediately on boot.
- **`npm run dev` no longer crashes on the missing Slack-trigger sidecar (#67).** The `.cjs` sidecar copy now runs as a vite `writeBundle` plugin, so both `dev` and `build` emit `out/main/slack-trigger.cjs` from one place. (v0.2.5 fixed only the packaged-build path, so a fresh clone's `npm run dev` still died at boot.)
- **Windows: node-pty ConPTY `AttachConsole` crash guarded (#65).** Companion to the Antigravity provider work — the main process no longer crashes when ConPTY fails to attach a console.
- **ASK ME reads in the memory font (#63).** The ASK ME board now uses VT323 instead of the chunky Pixelify Sans, matching the rest of the memory surfaces.

### Security
- **`downloadSlackFile()` host-pinned to Slack.** The Slack bot token is now only ever sent to `slack.com` / `*.slack.com` hosts — a defense-in-depth guard before the `Authorization: Bearer` header is attached (the URL is already Slack-issued + HMAC-verified, so this hardens against a future redirect/parsing change).

## [0.2.5] — 2026-06-10

A reliability + reach patch: a Windows-terminal regression fix, an agent-lifecycle
cleanup that ends the breaker inbox-flood, Slack requests that actually reply with
substance, a delegate toggle, six new tutorials/blogs, and an enriched landing diagram.

### Added
- **Delegate-to-agents toggle.** A toggle switch above the Send button in the god orchestrator's composer prepends a delegation instruction so a request fans out to available agents (and is handled one-by-one if none are free). God-only, default off.
- **AUTONOMOUS REQUEST PROTOCOL for Slack-origin requests.** Inbound Slack requests now run fully autonomously: god routes the request to the most-relevant agent, that agent does the work and **posts its substantive result back into the Slack thread itself**, then reports to god. It pauses only for high-severity actions (pushing to main, spawning infrastructure/paid services, deleting files it didn't create), and any decision it needs is asked as a numbered-options reply in the thread and correlated back by `thread_ts`.
- **Six new tutorials & blog posts** — webhook setup, the full Slack setup, deploying an automated PR-reviewer agent, deploying a blog-writer agent, why CLI agents are so powerful (and how the hive cuts token use), and why a mixed-capability swarm beats a clone army.
- **Enriched "how it works" landing diagram** — Slack / Webhook / Schedule triggers feeding the orchestrator, plus a band showing each agent in its own isolated local git worktree.

### Fixed
- **Windows agent terminals no longer die on Program-Files installs (#55).** `cmd.exe` is now invoked with a properly double-quoted command line (`/d /s /c`), so a Claude/node path containing a space (e.g. `C:\Program Files\…`) launches instead of splitting on the space.
- **Orphaned-agent lifecycle cluster (#56/#57/#58).** A stale agent entry with no live terminal no longer (a) re-writes a frozen cost-ledger row every ~30s, (b) trips the circuit breaker into an unclearable inbox-flood to the orchestrator, or (c) lingers un-archived — a startup migration archives no-PTY entries and the breaker now skips assistant/orphaned shells.
- **Slack replies are real answers, not empty confirmations.** Worker agents post the actual outcome into the thread; the orchestrator's auto-summary is now a fallback that never posts a bare "✅" with no content and skips threads already answered directly.

### Removed
- **Reverted the unfinished compact-protocol feature** — it was only half-wired (main-side committed, renderer-side unfinished) and broke the web typecheck. It will return fully wired in a later release.

## [0.2.4] — 2026-06-09

A multi-provider patch: Codex graduates to **full hive parity** via a native
lifecycle-hook bridge, the god orchestrator opens to its terminal by default, and a
handful of resilience fixes land.

### Added
- **Codex lifecycle-hook bridge — full hive parity.** Codex now joins the hive as a first-class, hive-aware provider: a native lifecycle-hook bridge maps Codex's events into the existing hook pipeline (live status + inbox-drain + outbox routing), and agy/codex dispatch is unified behind one path. Verified running hive-aware in bypass-permissions mode. (#47, #54)
- **Codex hook discovery via `config.toml [hooks]`.** The bridge registers through Codex's `config.toml [hooks]` surface rather than a bare `hooks.json`, matching how Codex actually discovers lifecycle hooks.

### Changed
- **God orchestrator opens to the Terminal sidebar by default.** Selecting the god agent no longer reopens a stale "ASK ME" tab — a leftover command-center tab request is cleared on select, so the panel mounts to its terminal default. The ASK ME tab is still one click away.
- **Landing + blog refreshed for multi-provider.** The landing page now presents Claude Code, Antigravity (Gemini), and OpenAI Codex as equal first-class providers (with a one-line mobile-friendly badge), and a grand v0.2.4 launch post + technical walkthrough replace the v0.2.3 posts.

### Fixed
- **Slack/webhook tunnel no longer crashes at load.** `tunnelmole` is ESM-only; a static `import` in the CommonJS-bundled Electron main process threw `ERR_REQUIRE_ESM`. It's now loaded via a dynamic `import()` inside `openTunnel()`, so the public ingress actually starts.
- **Heartbeat re-engages the god on an unread actionable inbox** — not only when the floor is quiet — so worker/human mail is drained promptly.
- **Slack done-summary stops retrying on terminal errors.** A permanently-failing post (e.g. the bot token missing `chat:write` → `missing_scope`) is now recorded and logged once instead of retrying every 5s and flooding the console; transient errors still retry.

## [0.2.3] — 2026-06-09

A multi-provider release: the floor is no longer Claude-only. Antigravity (Gemini)
and Codex agents become first-class hive participants, schedules get their own tab,
and the Slack / webhook ingress is moved off the flaky public tunnel.

### Added
- **First-class Antigravity (Gemini / `agy`) provider.** A worker can now run the Antigravity CLI as a full hive participant. Because `agy` has no Claude-style `--append-system-prompt`/`--settings` hooks, the hive identity + protocol ride in as the session's initial prompt, and a native `agy-hook` bridge normalizes Antigravity's lifecycle events into the existing hook pipeline so a Gemini worker gets the same live status + inbox-drain as Claude — on the subscription, no API key. (#54)
- **Schedules tab.** Recurring auto-dispatched missions (and the adaptive heartbeat) get their own Command-Center tab instead of an inline section. (#50)
- **Terminal work-order handoff for hookless providers.** A provider with no inbox-drain path now receives hive mail as a `WORK ORDER FROM HIVE` typed into its terminal, falling back to a god-bounce only if the renderer is unavailable. (#53)

### Fixed
- **Codex agents now follow the hive protocol and message back.** Codex spawned without the hive protocol or any hook, so it never read its inbox or wrote its outbox. Codex is now a non-hive-aware-but-inbox-capable provider: the protocol is injected as its initial (positional) prompt, its outbox is drained provider-agnostically by the router, and inbox mail reaches it via the renderer's idle inbox-wake nudge. Codex and Antigravity coexist in the provider union. (#47, #54)
- **Slack + webhook public URL no longer silently breaks.** The ingress used `localtunnel`/loca.lt, which now serves a browser interstitial that fails Slack's `url_verification` POST and breaks saved webhook URLs. Both `slack.ts` and `webhook.ts` now use **tunnelmole** (MIT, POSTs pass straight through), and a failed tunnel surfaces a real error instead of a silent "started" with no URL.

## [0.2.2] — 2026-06-07

A community polish release — almost entirely the work of @Gulum: a live context-window
gauge on every agent card, sharper terminals, correct Windows metering, and dispatch that
always routes through the god.

### Added
- **Live context-window gauge on each agent card.** A Claude Code statusLine pushes the session's exact token count and real context-window size after every response, so each agent card shows a precise live fuel gauge drawn from Claude Code itself instead of a transcript estimate. The gauge also zeroes the instant you send `/clear`, rather than briefly showing the previous session's full bar until the next response. (Thanks @Gulum — #12, closes #11.)
- **Per-session terminal theme toggle + Unicode 11 emoji widths.** Each terminal session can now switch its Claude theme independently, and emoji column widths follow Unicode 11 so wide glyphs stop nudging the cursor out of alignment. (The WebGL renderer, copy/paste, and `minimumContrastRatio` from v0.2.0 are kept as-is.) (Thanks @Gulum — #26.)
- **All human dispatch flows through the god.** Every Command Center dispatch now mails the god (`Task from the human`) instead of writing straight into a worker's inbox; the worker dropdown becomes a **suggested owner** (Michael still decides), so nothing skips the orchestrator. (Thanks @Gulum — #45, fixes #44.)
- **Dedicated context-window row on the monitor tab.** The Floor monitor's cumulative budget bar was being misread as a per-agent context gauge; a separate `ctx` context-window row now sits alongside it, so the live context window and the cumulative budget aren't confused. (Thanks @Gulum — #46.)

### Fixed
- **Windows usage meter no longer reads 0/0.** The transcript reconciler built the per-project directory name with the POSIX rule, but Claude Code on Windows encodes *every* non-alphanumeric character (including the drive colon), so the meter never found the transcript and always read 0 tokens / $0.00. (Thanks @Gulum — #34, fixes #10.)
- **Send-only assistant mail no longer black-holes.** Direct mail to the send-only prep assistant landed in an inbox nothing reads; the router now bounces it to the god (subject prefixed `[bounced …]`) instead of dropping it. (Thanks @Gulum — #33, fixes #32.)
- **Boot banner no longer stacks in scrollback.** `tryFit()` fired `resizePty` on every fit even when the dimensions were unchanged; redundant resizes are now skipped, so the boot banner stops re-stacking in the terminal history. (Thanks @Gulum — #8.)
- **Visible text-select cursor on the cream theme.** The hovering I-beam (an OS cursor that CSS color hints can't touch, drawn white by several Windows schemes) is now an inked I-beam with a halo, so it stays visible over the light terminal. (Thanks @Gulum — #39.)

### Acknowledgements
This release is almost entirely the work of @Gulum — thank you. Maintained by @chaitanyagiri.

## [0.2.1] — 2026-06-07

A small follow-up to v0.2.0 that makes the scheduler considerate of agents that are mid-task.

### Changed
- **Scheduled auto-compaction is queued, not forced.** The hourly ops-standup's terminal compaction is now enqueued per agent and delivered only when that agent is idle (deduped — at most one `/compact` pending at a time), so it compacts *between* steps instead of jamming a working terminal mid-step. The standup prompt now asks each agent to summarise its current task and next step, then resume from the same point after compacting.
- **Heartbeat is inbox-driven.** The floor heartbeat (`reengageGod`) no longer types directly into Michael's terminal; it drops its digest in his inbox, which the busy-aware inbox-wake delivers once he's idle.

### Docs
- Expanded the README roadmap (chat integrations, pluggable agent CLIs, realtime Michael).

## [0.2.0] — 2026-06-07

The observability and control release. v0.2.0 makes the fleet visible and keeps it in check — and it's a community release in the most literal sense: most of the work below came from external contributors. Huge thanks to everyone credited.

### Added
- **Command Center overhaul.** Michael's control surface was reworked into the place you actually run the floor from — the roster, dispatch, schedules, memory, and activity views now carry the new live signals (token budgets, telemetry, breaker state) without becoming a wall of numbers.
- **Per-agent token budgets + live fleet monitoring.** Every agent carries a token budget, and the floor monitors consumption live so a single agent can't quietly run the bill up.
- **Live OTel telemetry collector + per-model cost.** A built-in OpenTelemetry collector and a `UsageProvider` seam feed real usage in, with per-model cost attribution (interim transcript-backed stub behind the seam to start).
- **Fleet grid + per-agent tool-span waterfall.** A live grid of the whole fleet, plus a per-agent tool-span waterfall that shows what an agent spent its turn doing — which tool calls ran, in what order, for how long.
- **Agent-card context-window gauge.** The agent card's progress bar is repurposed into a context-window gauge so you can see at a glance how close each agent is to filling its context. (Thanks @Gulum — #12.)
- **Circuit breaker.** A steer → constrain → stop ladder plus a cost/runaway guard, fed by hook signals (repeated identical tool calls), an `onApiError` seam for error-storm trips, and budget config.
- **Scheduler heartbeat.** A heartbeat beat tracks each agent's last output (quiet/idle signals), enforces circuit-breaker policy, and adds spawn guardrails; the SCHEDULES view shows the heartbeat row plus last-fired / next-fired times. (Thanks @albozes — #2.)
- **Human-in-the-loop, mid-run.** A HITL gate, mid-run steer, and graceful stop all delivered through hook returns — approve, redirect, or cleanly halt an agent mid-turn instead of yanking it.
- **Durable SQLite persistence (Phase A).** A SQLite durable store persists window bounds and history, alongside a persisted `session_id` and a durable cost ledger (`cost-ledger.jsonl`) so cost and provenance survive restarts.
- **MemoryReflector — memory condensation.** The janitor's missing condense half: a reflector that condenses memory instead of only mining it, keeping the semantic store lean.
- **Configurable hive/memory home folder.** Point the hive and memory home at a folder of your choosing, with a safe move that relocates existing data.
- **One-click "Restore team."** After a harness restart, a single click brings back the last session's workers — no more re-adding agents one by one. (Thanks @Gulum — #16.)
- **Delete scheduled missions.** Scheduled missions now have a delete button. (Thanks @Gulum — #9.)
- **New avatar states.** A compacting state (on `PreCompact`) and a looping state (when the breaker engages) so the floor reflects what the control layer is doing.

### Fixed
- **Terminal contrast + HiDPI legibility.** A `minimumContrastRatio` floor and a tuned light palette (including dual fg/bg-legible green/yellow) keep text legible on coloured backgrounds across both the new and legacy terminal views.
- **Crisp, readable floor text.** A HiDPI canvas, bold bubbles, and a walk-flicker fix sharpen office-floor text; thought-cloud text now stays 1:1 when the window shrinks. (Thanks @Gulum — #20.)
- **Terminal no longer jumps to the top of history on first scroll**, and the viewport dead zone is gone (re-sync routed through xterm, not the DOM). (Thanks @Gulum — #8.)
- **Windows: keep the hive running behind the lock screen.** The hive no longer freezes when Windows locks — keep-awake plus no throttling. (Thanks @Gulum — #18.)
- **Live agent statuses** and **composer-draft fixes** for the message-queue composer. (Thanks @Gulum — #7, #27, #28.)
- **Palace writer-lock serialization** and **Windows named-pipe + mempalace detection** so the hook server and semantic memory work on Windows. (Thanks @Xileck.)
- **Per-PTY input serialization** so the boot sequence can't jam mid-spawn; restored `+x` on the `node-pty` spawn-helper so agents can spawn.
- **GOD orchestration tabs** are now scrollable; the title-bar settings button is a clear gear chip.
- **Global `defaultModel` wins over role tier** (an explicit per-agent pick still wins); cost-ledger row is fully snake_case for a 1:1 SQLite migration (#4).

### Acknowledgements
Reported / requested by the community: @JLAD75 (Windows hive router / `hooks.sock` — #1), @billrehm (Windows GOD-spawn error 193 — #22), @darrensheffield (uv-not-installed assumption — #30; macOS Gatekeeper — #29), @pdurlej (first-class Codex CLI provider request — #21), @wild-gobatz (agents showing idle until clicked — #3). Maintained by @chaitanyagiri.

## [0.1.9] — 2026-06-06

### Added
- **Hourly ops standup.** A built-in scheduled mission (enabled by default) where the GOD orchestrator reviews every agent — who's doing what, whether tasks are on track, and whether agents are still running — and **compacts each terminal's context** on the same hourly cadence to keep agents lean. Toggle it in the Command Center; a one-time migration seeds it into existing installs (and won't re-add it once deleted).

### Fixed
- **Agents exited on their own at a "Bypass Permissions mode" prompt.** Agents spawn with `--permission-mode bypassPermissions`, which on a fresh machine shows a one-time interactive "WARNING: Bypass Permissions mode … 1. No, exit / 2. Yes, I accept" prompt the terminal couldn't answer, so the agent exited code 1 within seconds. The harness now idempotently pre-accepts Claude Code's dangerous-mode warning (`skipDangerousModePermissionPrompt` / `skipAutoPermissionPrompt`) and per-folder trust before each spawn.
- **Blog cards.** The colored thumbnail tile sat flush against each card's bold border; it's now inset with padding for breathing room (desktop + mobile).
- **Windows: hook server + semantic memory.** The hook server now binds a named pipe on Windows (where Node IPC isn't a filesystem socket), and `mempalace` is detected via `where` + the standard `.exe` install locations so semantic memory works on Windows. POSIX behavior unchanged. (Thanks @Xileck — #4.)
- **Palace mining writer-lock collisions.** Mining is now serialized — a single writer at a time with a re-entrancy guard — fixing "palace is held by PID …" failures when multiple agents mined concurrently. (Thanks @Xileck — #5.)
- **MemPalace index noise.** Each agent's `.gitignore` is ensured before mining so `settings.json`, the cursor file, and raw inbox/outbox message JSON stay out of the semantic index — keeping recall and wake-up focused on real memory.

## [0.1.8] — 2026-06-05

### Fixed
- **Windows agent spawn.** Launching an agent on Windows failed with `cannot create process, error code: 2` (ENOENT) because binary and PATH resolution were Unix-only (`SHELL`/`/bin/zsh`, `-ilc`, `which`, and Unix-only fallback paths). Windows now resolves `claude` via `where`, checks the standard Windows install locations (`%APPDATA%\npm\claude.cmd`, `%LOCALAPPDATA%\Programs\claude`, `%USERPROFILE%\.claude\local`), uses the process `PATH` directly (no login-shell probe), and recognizes Windows-style (`\`) absolute paths. macOS and Linux resolution is unchanged; the Unix fallbacks now also include `~/.volta/bin`.

## [0.1.7] — 2026-06-04

### Added
- **Slack → Michael's queue.** A new Slack integration (Settings → Slack) pipes a channel's messages straight into Michael's message queue — paste a message in Slack and it lands in his queue exactly as if you'd typed it. Off by default; every request is verified with your Slack signing secret (HMAC + 5-minute replay guard) before it's accepted, and a localtunnel exposes the local webhook for Slack's Event Subscriptions.

### Changed
- **Approvals are now native.** The in-app approvals queue/panel is removed in favor of native Claude Code human-in-the-loop prompts. A `to:"human"` decision now reaches you through Michael's session and native permission prompts — approvable from your phone via `/remote-control` — and Michael boots straight into running the floor.

### Fixed
- The floating approvals panel could re-queue an item when you approved it (`resolveApproval` re-routed the message back into the queue). Moving to native HITL removes the panel and the bug.

## [0.1.6] — 2026-06-04

### Added
- **Per-agent git worktrees.** A 'Git isolation' toggle in Add Agent auto-provisions a dedicated worktree (`<harnessHome>/worktrees/<agentId>/`) on spawn and tears it down on kill. Agents on the same repo never collide on branches.
- **Task kanban with dependencies.** A Tasks tab in the Command Center renders a full kanban board (todo / doing / blocked / done). Each task carries an assignee, a `dependsOn[]` list, priority, and description — and persists in `hive/tasks.json` via a new `hive:writeTasks` IPC channel.
- **Scheduled missions.** A Schedules section in the Floor tab lets you define recurring auto-dispatch missions (label, interval, target agent, body). The main process fires each on a `setInterval`, stamps `lastFiredAt`, and persists the list in config.
- **Real token & cost telemetry.** The Activity tab reads `~/.claude/projects/` JSONL transcripts — the same files Claude Code writes — and displays actual input/output/cache token counts and estimated USD cost per agent per model. No more proxy tool-call counts.
- **Global hive text search.** Full-text search across `board.md`, `tasks.json`, and all agent `memory.md` files, available in the Memory tab alongside MemPalace semantic search.
- **Threaded chat.** A Messages tab in each agent's sidebar renders every hive message grouped by conversation with full reply chains and an inline reply form.
- **Memory graph.** A visual graph in the Command Center Memory tab maps agents and their knowledge relationships.
- **GitHub issue ingestion.** An Issues section in the Floor tab pulls open issues from any registered repo via `gh issue list` and lets you assign them to any agent with one click.
- **CI status watcher.** A CI Status section in the Activity tab polls `gh run list` for every registered repo and shows live pass/fail/in-progress status for GitHub Actions runs.
- **Desktop notifications.** Native OS notifications fire when an agent finishes a task or is waiting for your input. Toggle in Settings.
- **Agent archival.** Closing an agent's tab archives it (memory + history intact) rather than deleting it permanently.

### Fixed
- Scheduler now honors `lastFiredAt` on config reload — missions don't double-fire after a save.
- PTY lifecycle teardown runs on natural process exit as well as explicit kill, so worktrees are cleaned up reliably.
- Task IDs fall back to a stable UUID when the title is empty; `writeTasks` IPC validates its input.

## [0.1.5] — 2026-06-04

### Added
- **Dwight, Michael's prep assistant.** A persistent, visible assistant agent
  (Sonnet, 1M context) spawns on startup. A global **enrich** toggle routes
  Michael's queued prompts through Dwight first — he gathers repo context and
  rewrites the prompt, then forwards it to Michael through the hive; toggle it off
  and prompts go straight to Michael.
- **Michael's Command Center.** His sidebar becomes a control surface with
  Terminal, Floor (agent roster + **per-agent model selector** with safe restart,
  a dispatch box, and working dirs), Memory (MemPalace search + per-agent memory),
  and Activity (live log feed + board + usage proxy), plus a copyable Claude
  command handbook.
- **Per-agent model selection** — a model picker in **Add Agent**, a shared model
  list, and a message-queue composer with the enrich toggle.
- **Getting-started tutorial** on the blog (canonical install + first-run walkthrough),
  with Blog/tutorial CTAs and a redesigned "How it works" section on the landing page.

### Fixed
- Agents no longer read **"idle" while still working** — a Stop blocked mid-turn now
  reports `blocked` so the UI keeps the agent in its working state.
- Long agent thought/tool labels now **word-wrap inside their cards** instead of
  overflowing the bubble horizontally (Pixi word-wrap with a raw-length cap so a
  pathological string can't grow a runaway-tall card).
- Switching agent terminals now lands at the **latest output**, while resizes
  preserve scroll position; the idle action label no longer echoes the "idle" badge.

## [0.1.4] — 2026-06-04

### Added
- **Signed macOS builds.** The app now ships with a hardened-runtime Developer ID
  signature (notarization is attempted in CI and stapled when it succeeds; the build is
  best-effort, so a notarization hiccup never blocks a release). Because macOS binds a
  folder-access (TCC) grant to a stable code signature, you're now prompted for
  Documents/Desktop/Downloads access **once** instead of on every agent action.
  Usage-description strings explain each prompt. Signing/notarization run in CI only
  when Apple credentials are present, so contributor builds stay unsigned and green.
- **Blog at [/blog](https://munderdiffl.in/blog/)** — an Eleventy-generated static blog
  sharing the landing page's neo-brutalist design system, seeded with the first posts
  on long-term memory, multi-agent harnesses, and MemPalace, plus tag/topic indexes and
  an RSS feed.
- **On-site SEO/AEO metadata** — JSON-LD, `robots.txt`, a root `sitemap.xml`, and richer
  link-unfurl/meta tags across the site.

## [0.1.3] — 2026-06-01

### Added
- **Settings panel** (title-bar gear) with a **Reset & start over** action that wipes
  Michael's memories, the entire hive (every agent, message, task, and the board), and
  the semantic-memory palace, then relaunches the app into onboarding.
- Boot loader ("clocking in") shown while the GOD agent initializes, so returning users
  no longer see the empty "add agent" screen during startup.

### Fixed
- Crash dialog on quit caused by sending IPC to an already-destroyed window during
  teardown; all renderer sends are now destroyed-safe and shutdown steps are best-effort.
- Michael no longer marches to the door flagged "needs you" right after finishing a turn —
  idle "waiting for input" notifications now let him linger at his desk instead of
  escalating as a blocked/needs-action state.

## [Brand & rename]

### Added
- Brand identity: **Munder Difflin** — logo (`docs/logo.svg`), square mark
  (`docs/logo-mark.svg`), and hero banner (`docs/banner.svg`).
- Landing page at `docs/index.html` (GitHub Pages–ready).
- In-app branding: window title, boot screen, title-bar `MD` badge, and fullscreen
  header captions.
- Open-source community files: `SECURITY.md`, `CHANGELOG.md`, issue/PR templates, and a
  CI workflow.

### Changed
- Renamed the project from *Claude Terminal Harness* to **Munder Difflin** across the
  README, docs (`SPEC.md`, `DESIGN.md`, `HIVE.md`), `package.json`, and the app UI.

## [0.1.0] — 2026

Initial working prototype.

### Added
- Electron + React + TypeScript shell (electron-vite).
- Real terminals via `node-pty`, rendered with xterm.js; multi-agent spawn/write/
  resize/kill over typed IPC (`window.cth`).
- Pixi.js office floor: Tiled map, camera, recolored cast, pathfinding, seat assignment,
  tool bubbles, and message envelopes.
- The hive: on-disk multi-agent layer (`hive.ts`), hook server + `cth-hook` shim and
  `Stop`-loop (`hooks.ts`), and a semantic memory layer (`memory.ts`).
- GOD orchestrator agent, approvals queue, and memory search panel.
- Sandboxed file browser + CodeMirror editor and a git tab (status, log, branches,
  commit graph).
- Onboarding wizard, safe-quit guard, and a tokenized SNES/Animal-Crossing design
  system.

[0.1.0]: https://github.com/chaitanyagiri/munder-difflin/releases/tag/v0.1.0
