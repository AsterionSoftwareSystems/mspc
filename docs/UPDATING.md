# Actualizar Munder Difflin a 0.4.682 · Updating Munder Difflin to 0.4.682

> **0.4.682** es 0.4.681 con Codex y Kimi funcionando como Claude: sus errores (límite de uso, inicio de sesión) se ven en una tarjeta y la app espera a que se renueve el límite; Codex se actualiza desde Ajustes → cuentas de Codex; varias cuentas de Codex trabajan juntas; y Claude suma Fable 5.2, Mythos 5.2 y Mythos 5.1. · **0.4.682** is 0.4.681 with Codex and Kimi working the way Claude does: their errors (usage limit, login) show on a card and the app waits for the limit to reset; Codex updates from Settings → Codex accounts; several Codex accounts work together; and Claude gains Fable 5.2, Mythos 5.2 and Mythos 5.1.
>
> **0.4.681** es 0.4.680 con ASTRAL al día (8f2dc66): en Windows vuelven el núcleo nativo y el vigilante de archivos de ASTRAL, que 0.4.679 y 0.4.680 tenían apagados porque hacían caer la app; ASTRAL ya los corrigió. Si querés seguir sin ellos, `ASTRAL_NATIVE=off` / `ASTRAL_WATCH=off` en el entorno se siguen respetando. · **0.4.681** is 0.4.680 with ASTRAL brought up to date (8f2dc66): on Windows ASTRAL's native core and file watcher are back, after 0.4.679 and 0.4.680 had them off because they crashed the app; ASTRAL has fixed that. To stay without them, `ASTRAL_NATIVE=off` / `ASTRAL_WATCH=off` in the environment are still honoured.
>
> **0.4.680** es 0.4.679 con otro arreglo urgente para Windows (con la cuenta de Claude «Por defecto», `/login` no podía guardar el inicio de sesión; si la usaste en 0.4.677 a 0.4.679, revisá las carpetas de trabajo de tus agentes: puede haber carpetas sueltas `projects/`, `backups/`, `plugins/` o `sessions/` que son datos de Claude, no de tu proyecto), y 0.4.679 era 0.4.678 sin los módulos nativos de ASTRAL en Windows y con un aviso cuando otra copia ya está abierta; los pasos de abajo valen igual, leyendo 0.4.680 donde dice 0.4.678. · **0.4.680** is 0.4.679 with another urgent Windows fix (on the "Default" Claude account, `/login` could not save the sign-in; if you used it on 0.4.677 to 0.4.679, check your agents' working folders for stray `projects/`, `backups/`, `plugins/` or `sessions/` folders, which are Claude data, not your project's); 0.4.679 was 0.4.678 without ASTRAL's native modules on Windows and with a prompt when another copy is already open; the steps below apply as written, reading 0.4.680 for 0.4.678.

> Este archivo se publica en el repositorio como `docs/UPDATING.md` y viaja con la release.
> Español primero; English below.

> **Versión:** esta release **sube el número a 0.4.682**, y otra vez hay **Linux y Windows**. Podés
> verificar la actualización por el **número de versión** que muestra la app (0.4.678) y, además, por
> el **nombre del archivo** y su **sha256**.
> **Esta tanda trae tres artefactos**, los tres **sin firmar**: para Linux el **AppImage x86_64**
> (`MSPC-0.4.678-linux-x86_64.AppImage`), y para Windows un **instalador NSIS**
> (`MSPC-0.4.678-win-x64-setup.exe`) y un **portable**
> (`MSPC-0.4.678-win-x64-portable.exe`) — ver el **Escenario C**.
> **Los nombres no llevan hash del commit:** son exactamente los de arriba, y los tres empiezan
> con `MSPC-`.
>
> **Antes de actualizar a 0.4.678.** Es una release de **arreglos**: en Windows, el estado de un agente en segundo
> plano ya no se congela y la terminal de un agente usa el `PATH` correcto; el freno de circuito ya no pausa a un
> agente que corre o espera la suite de tests; y cada release queda atada al ASTRAL que fija `main` (ver el
> CHANGELOG). No hay pasos nuevos para actualizar. **Volver a 0.4.677** no pide ningún paso extra. **Volver a
> 0.4.676 o antes** sí: primero, con 0.4.678 abierta, usá **Archivo → «Preparar los stores de ASTRAL para una
> versión anterior…»**; sin ese paso esas versiones rechazan los stores de ASTRAL que 0.4.678 abrió.
>
> **Si una máquina corrió 0.4.670 o 0.4.671:** podés instalar 0.4.678 directo. Respaldá antes
> `~/.config/munder-difflin`. Los archivos que agregaron (`authority.key`, `config.seal.json`,
> `router-hmac.key`, `audit.jsonl`) 0.4.678 no los usa. Equipos: 0.4.670 movió la lista de equipos
> emparejados fuera del hive; 0.4.678 no la ve, así que hay que volver a emparejar cada equipo.
>
> **0.4.670 y 0.4.671 quedaron congeladas:** 0.4.678 sigue la línea de 0.4.668 (vía 0.4.673, 0.4.674, 0.4.675, 0.4.676 y 0.4.677) y no trae sus cambios (de 0.4.668 se pasó directo a 0.4.673; 0.4.669 y 0.4.672 no existen).
> **Tampoco existe una 0.4.666:** se saltó a propósito (de 0.4.665 se pasó a 0.4.667).
>
> **El Escenario B asume que ya estás en 0.4.677.** Si venís de **0.4.676 o de 0.4.675** te estás
> salteando una o dos secciones del [`CHANGELOG`](../CHANGELOG.md), y para ese caso está el
> **Escenario B2**, que dice cuáles leer. **Las secciones 0.4.677, 0.4.676, 0.4.675, 0.4.674, 0.4.673, 0.4.668 y 0.4.667 no te piden ninguna acción, la 0.4.665 solo te pide algo en Windows si usás Equipos** (la regla del Firewall, ver la
> nota de abajo), **la 0.4.664 solo te pide actualizar Claude Code si vas a usar Sonnet 5.5** (ver la nota de
> abajo), **las 0.4.663, 0.4.662 y 0.4.661 no te piden ninguna acción, la 0.4.660 solo te pide revisar los permisos de
> Equipos** (ver la nota de abajo), **y las 0.4.659, 0.4.658 y 0.4.657 no te piden ninguna acción** (en Windows, la 0.4.659 suma el paso del
> Firewall del Escenario C). La que
> **puede pedirte una** es la de **0.4.656** (los agentes de una segunda cuenta de Claude: las
> sesiones ya perdidas se rescatan a mano y esos archivos no viven para siempre), y esa la necesitás
> **sólo si venís de 0.4.655 o de antes**.
>
> **Y si venís de 0.4.654 o de antes, no bajes un 0.4.655 «de paso»:** los paquetes de 0.4.655 anteriores a su
> addendum **no arrancan con una configuración real**, y el número de versión no los distingue. Andá
> directo a 0.4.678.
>
> **Desde 0.4.665, en Windows, si usás Equipos: la regla del Firewall vale en todas las redes, Pública
> incluida** (Windows pone como Pública cada red nueva, y con la regla anterior el emparejamiento no
> llegaba). El instalador para todos los usuarios la reemplaza solo; con una instalación «solo para
> vos» o el portable, la app avisa arriba de la sección de Equipos y el botón la reemplaza pidiendo
> permiso **una vez** (ver el paso 6 del Escenario C). En Linux no hay nada que hacer.
>
> **Claude Sonnet 5.5 necesita Claude Code 2.1.284 o más nuevo.** Desde 0.4.664 el selector de modelos
> ofrece Sonnet 5.5, pero un Claude Code más viejo no lo reconoce: antes de elegirlo para un agente,
> actualizá Claude Code (`claude update`) y confirmá con `claude --version`. Ningún modelo se quitó:
> los viejos quedan bajo «Ver más viejos» en el selector y los agentes que ya los usan siguen igual.
>
> **Desde 0.4.660, solo si usás Equipos: emparejar ya es dar permiso** (te importa si venís de
> 0.4.659 o de antes). Hasta la 0.4.659 dos máquinas se emparejaban y después no podían mandarse nada, porque los permisos entre equipos venían apagados
> y nada lo decía. Desde la 0.4.660, emparejar los activa. **Si ya tenés equipos emparejados, al
> primer arranque de una versión 0.4.660 o posterior la app los activa una sola vez:** «Intercambiar estado y hallazgos con
> equipos emparejados», «Enviar trabajo a un equipo emparejado», **«Aceptar trabajo de un equipo
> emparejado»** y, en cada equipo emparejado, «Permitir que este equipo coordine trabajo». Si no querés
> alguno, apagalo en **Configuración > Equipo** después de ese arranque: no se vuelve a activar solo
> (emparejar un equipo nuevo sí los activa otra vez). La **parada de emergencia** nunca se toca.

---

# Español

Munder Difflin 0.4.678 es una **actualización en el mismo lugar** de tu instalación existente. Usa la
**misma carpeta de configuración, la misma base de datos y los mismos secretos** que la versión
anterior: no migra ni copia nada, solo reemplaza el ejecutable. La app nueva y la vieja comparten
identidad, así que **nunca deben correr las dos a la vez**.

| Sistema | Carpeta de configuración |
|---|---|
| Linux | `~/.config/munder-difflin` |
| Windows | `%APPDATA%\munder-difflin` (o sea `C:\Users\<tú>\AppData\Roaming\munder-difflin`) |

Contiene `config.json`, `harness.db` (tu base de datos) y los secretos. **Respáldala antes de
actualizar** en los tres escenarios.

## Regla de oro al cerrar

La app no tiene un cierre desatendido: al pedir que se cierre aparece el diálogo **«QUITTING NOW?»**
con dos botones.

- Hacé clic en **«closing time»** (el botón del reloj): los agentes guardan su trabajo, confirman, y
  la app se cierra sola. **Esperá** a que se cierre por sí misma.
- **NO** hagas clic en **«kill all & quit»**: eso mata a los agentes sin que guarden.

---

## Escenario A — Desde Munder Difflin 0.4.6 (AppImage) en Linux

1. **Respaldo de la config** (sin cachés):
   ```bash
   tar --exclude='Cache' --exclude='Code Cache' --exclude='GPUCache' --exclude='Singleton*' \
       -czf ~/munder-difflin-config-backup-$(date +%Y%m%d).tar.gz -C ~/.config munder-difflin
   ```
2. **Cerrá 0.4.6** con **«closing time»** (no «kill all»). Esperá a que cierre.
3. **Verificá la descarga**, después **guardá el viejo** y **poné el nuevo en el mismo lugar**.
   Comprobá el archivo descargado contra su checksum en **su propia carpeta** (donde el nombre coincide
   con el `.sha256` publicado):
   ```bash
   cd ~/Descargas
   sha256sum -c MSPC-0.4.678-linux-x86_64.AppImage.sha256   # debe imprimir: ... OK
   ```
   Recién ahí instalá:
   ```bash
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage             # respaldo del viejo
   cp -f ~/Descargas/MSPC-0.4.678-linux-x86_64.AppImage Munder-Difflin.AppImage     # el build nuevo
   chmod +x Munder-Difflin.AppImage
   ```
   Al reemplazar **en el mismo path**, tu lanzador y el handler `munderdifflin://` siguen igual.
4. **Primer arranque**: abrí la app desde el mismo lanzador/ícono de siempre.
5. **Verificá**:
   - La app muestra la versión **0.4.678** (Ajustes / Acerca de).
   - Tus agentes vuelven **reanudados** (retoman su sesión, no empiezan de cero).
6. **Rollback** (si algo salió mal):
   ```bash
   # cerrá la app nueva (closing time), después:
   cd ~/Applications && cp -f Munder-Difflin-prev-*.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   rm -rf ~/.config/munder-difflin && tar -xzf ~/munder-difflin-config-backup-*.tar.gz -C ~/.config
   # reabrí la app
   ```

## Escenario B — Desde MSPC 0.4.677 en Linux

Es una actualización de versión normal (**0.4.677 → 0.4.678**). MSPC ya usa
`~/.config/munder-difflin`, así que solo reemplazás el AppImage en el mismo path. Este escenario
cubre ese salto y nada más.

1. **Respaldo de la config** (igual comando que en A). Este respaldo es la otra mitad del rollback:
   guardalo hasta confirmar que 0.4.678 quedó bien.
2. **Cerrá 0.4.677** con **«closing time»**.
3. **Verificá la descarga, guardá el viejo (con fecha) y poné el nuevo en el mismo path**:
   ```bash
   cd ~/Descargas && sha256sum -c MSPC-0.4.678-linux-x86_64.AppImage.sha256   # debe imprimir: ... OK
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage
   cp -f ~/Descargas/MSPC-0.4.678-linux-x86_64.AppImage Munder-Difflin.AppImage
   chmod +x Munder-Difflin.AppImage
   ```
   > **Si tu máquina tiene el canal firmado** (existe
   > `~/.local/share/mspc-release/verify-and-update.sh`): en vez de los comandos de arriba podés
   > verificar e instalar el paquete recibido por LocalSend con ese script — primero
   > `verify-and-update.sh <carpeta-recibida>` (solo verifica, no cambia nada) y después con
   > `--run` (hace este mismo reemplazo, con firma verificada y respaldo automático). Si el script
   > no está, usá los comandos de arriba.
4. **Arrancá y verificá**: la app muestra **0.4.678** y los **agentes se reanudan**.
5. **Rollback** (si algo salió mal) — te devuelve a **0.4.677** (el respaldo con fecha del paso 3
   ES tu versión anterior). 0.4.677 ya entiende los stores de ASTRAL que 0.4.678 abrió: no hace falta ningún
   paso antes.
   ```bash
   cd ~/Applications && cp -f Munder-Difflin-prev-<FECHA>.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   ```
   Usá el **nombre exacto** del respaldo que creaste en el paso 3 (una máquina que viene
   actualizando puede tener varios `Munder-Difflin-prev-*.AppImage`; el glob del rollback de A
   sirve solo cuando hay uno). Si después del rollback la app no arranca limpia, restaurá también
   el respaldo de config del paso 1: 0.4.677 puede no entender estado que 0.4.678 ya escribió.

## Escenario B2 — Desde MSPC 0.4.675 o 0.4.676 en Linux (te saltás una o dos versiones)

Mecánicamente es idéntico al Escenario B: reemplazás el AppImage en el mismo path y nada más. Lo que
cambia es **cuántas versiones te saltás** — **0.4.676 → 0.4.678** se salta una (la 0.4.677), y
**0.4.675 → 0.4.678** se salta dos —, así que hay cosas que el Escenario B no te dice.

**Primero, leé las secciones del [`CHANGELOG`](../CHANGELOG.md) que te salteaste.**

- **La sección 0.4.677 la necesitás en los dos casos.** Ahí están el arreglo de las cuentas de Claude y ASTRAL
  como control de versiones por defecto. Para actualizar no te pide nada; para volver atrás sí (paso 5).
- **La sección 0.4.676 la necesitás sólo si venís de 0.4.675 o de antes, y no te pide ninguna acción.** Ahí «closing time» ya no
  espera a los agentes que pausaste, las tarjetas guardan cuándo se terminaron, las terminadas salen del
  tablero PREGUNTAME, y los paquetes pesan menos.
- **La sección 0.4.675 la necesitás sólo si venís de 0.4.674 o de antes, y no te pide ninguna acción.** Ahí la ventana entra en
  pantallas chicas y se puede achicar, Equipos reintenta solo si el puerto de emparejamiento está
  ocupado, la app avisa si falta la CLI de un motor o no inició sesión, y un agente ya no queda trabado
  por un aviso escrito en la terminal sin enviar.
- **La sección 0.4.674 la necesitás sólo si venís de 0.4.673 o de antes, y no te pide ninguna acción** (salvo que, al primer
  arranque, las tarjetas `done` con 7 días sin cambios pasan a `tasks-archive.json`; no se pierde nada).
  Ahí un `HEAD.lock` viejo ya no frena los commits del hive, el `gc` de git corre dentro del commit, un
  mensaje de outbox con saltos de línea se repara en vez de ir a cuarentena, y las tarjetas terminadas
  viejas se archivan.
- **La sección 0.4.673 la necesitás sólo si venís de 0.4.668 o de antes, y no te pide ninguna acción** (salvo en una máquina que
  corrió 0.4.670 o 0.4.671, ver la nota del principio). Ahí las instrucciones de los agentes recomiendan
  pasar siempre primero por el god para hablar con otro equipo, detener un agente ya no puede matar
  procesos ajenos, y Slack caído ya no cuelga la app.
- **La sección 0.4.668 la necesitás sólo si venís de 0.4.667 o de antes, y no te pide ninguna acción.** Ahí cada agente
  tiene como mucho una tarjeta de «terminal trabada», responderla o descartarla lo pausa, y aparece
  PAUSADO con Reanudar en su tira de controles.
- **La sección 0.4.667 la necesitás sólo si venís de 0.4.665 o de antes, y no te pide ninguna acción.** Ahí cada cuenta
  muestra quién inició sesión junto a un nombre que le ponés vos («Trabajo · ana@ejemplo.com»), el
  nombre se pone en el mismo paso del inicio de sesión, y de Codex la app lee solo el email.
- **La sección 0.4.665 la necesitás sólo si venís de 0.4.664 o de antes, y solo te pide algo en Windows si usás Equipos**
  (reemplazar la regla del Firewall una vez, ver el paso 6 del Escenario C). Ahí emparejar pasó a
  cerrarse con un clic de cada lado, apareció «Buscar equipos», los mensajes dejaron de pedir un
  permiso que no se veía, y la regla del Firewall pasó a cubrir todas las redes.
- **La sección 0.4.664 la necesitás sólo si venís de 0.4.663 o de antes, y solo te pide actualizar Claude Code si vas a usar
  Sonnet 5.5** (ver la nota del principio). Ahí el catálogo de modelos se puso al día (Sonnet 5.5,
  entre otros), los modelos viejos quedaron bajo «Ver más viejos» sin quitarse, y el contador de
  costos pasó a usar los precios correctos.
- **La sección 0.4.663 la necesitás sólo si venís de 0.4.662 o de antes, y no te pide ninguna acción.** Ahí emparejar por
  dirección empezó a avisar cuando la dirección está mal escrita, los textos en castellano recuperaron
  sus tildes, y la presencia de un equipo dejó de depender de un fallo anterior al intento en curso.
- **La sección 0.4.662 la necesitás sólo si venís de 0.4.661 o de antes, y no te pide ninguna acción.** Ahí la tarjeta de
  Equipos empezó a decir qué tanto miró el recorrido de la red (y que una máquina puede faltar),
  «Comunicación entre equipos» apagada pasó a apagar también el saludo y el recorrido, y dejaron de
  superponerse los saludos de presencia.
- **La sección 0.4.661 la necesitás sólo si venís de 0.4.660 o de antes, y no te pide ninguna acción.** Ahí los equipos
  empezaron a encontrarse aunque la red no deje pasar los anuncios (un saludo TCP firmado cada 15
  segundos y un recorrido de la red local cada 5 minutos), parar corta esa búsqueda al instante, y la
  tarjeta de cada equipo emparejado tiene «Delegar una tarea…».
- **La sección 0.4.660 la necesitás sólo si venís de 0.4.659 o de antes, y lo único que te pide es revisar permisos si
  usás Equipos** (ver la nota del principio). Ahí los equipos emparejados empezaron a mandarse
  mensajes, «enviado» pasó a significar que el otro equipo lo recibió, emparejar pasó a dar los
  permisos, y la parada de emergencia empezó a valer también para lo que entra.
- **La sección 0.4.659 la necesitás sólo si venís de 0.4.658 o de antes, y en Linux no te pide ninguna acción.** Ahí apagar y
  prender el trabajo entre equipos dejó de poner la app en negro (esta vez de verdad), las máquinas
  emparejadas dejaron de pasar a «desconectado» a los pocos minutos, cada equipo emparejado muestra si
  de verdad se puede hablar con él y si no por qué, los mensajes a Codex y Kimi dejaron de apilarse
  sobre un prompt trabado, y Configuración dejó de prometer actualizaciones automáticas. Lo de la regla
  del Firewall es solo de Windows (Escenario C, paso 6).
- **La sección 0.4.658 la necesitás sólo si venís de 0.4.657 o de antes, y no te pide ninguna acción.** Ahí desactivar
  el trabajo entre equipos dejó de poner toda la app en negro (una pantalla que te dice qué falló, en
  lugar del negro; la causa de fondo se terminó de arreglar recién en la 0.4.659), se puede emparejar
  escribiendo la IP de la otra máquina, el panel de equipos dice por qué no encuentra a nadie, y la X
  de cada ventana de agente abre un menú en vez de borrar o cerrar por vos.
- **La sección 0.4.657 la necesitás sólo si venís de 0.4.656 o de antes (diecisiete saltos o más), y tampoco te pide ninguna acción.** Ahí los agentes
  dejaron de quedarse esperando horas con un comando escrito en la terminal y nunca enviado; el
  trabajo de la **segunda cuenta de Claude** siguió en skills y en el cálculo de uso (las skills
  instaladas bajo un perfil que no es el predeterminado ya aparecen en la lista, y el consumo se lee
  de la cuenta del agente y no de la predeterminada); la capa de equipos dejó de inventar una causa
  cuando una consulta nunca llegó a correr; y un mensaje a un agente que no existe ya no se pierde en
  silencio.
- **Si venís de 0.4.655 o de antes** (dieciocho saltos o más), leé también la **sección 0.4.656**: es la
  única que **puede pedirte una acción**: ahí se arregló que los agentes de una **segunda cuenta de Claude**
  empezaran sesión nueva en cada arranque. Las conversaciones que ya se perdieron **no se reanudan
  solas** y se rescatan a mano pegando el identificador de la sesión vieja en *resume session*.
  **Conviene hacerlo cuanto antes:** esos archivos los administra la herramienta de Claude y no viven
  para siempre. En la misma sección: la clave de organización se escribe una vez y ahora se puede
  quitar con un botón, un guardado que falla ya no se ve igual que uno que funcionó, y un campo de
  Motores de IA ya no muestra algo distinto de lo guardado.

**Segundo, si venís de 0.4.654 o de antes, no bajes un 0.4.655 «de paso».** Los paquetes de 0.4.655 anteriores a
su addendum **no arrancan con una configuración real**, y el número de versión no los distingue. Andá
directo a 0.4.678.

Los pasos son los cinco del Escenario B, con estos comandos:

1. **Respaldo de la config** (igual comando que en A). Guardalo hasta confirmar que 0.4.678 quedó bien.
2. **Cerrá la versión que tenés** (0.4.675 o 0.4.676) con **«closing time»**.
3. **Verificá la descarga, guardá el viejo (con fecha) y poné el nuevo en el mismo path**:
   ```bash
   cd ~/Descargas && sha256sum -c MSPC-0.4.678-linux-x86_64.AppImage.sha256   # debe imprimir: ... OK
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage
   cp -f ~/Descargas/MSPC-0.4.678-linux-x86_64.AppImage Munder-Difflin.AppImage
   chmod +x Munder-Difflin.AppImage
   ```
   > El canal firmado (`~/.local/share/mspc-release/verify-and-update.sh`) sirve igual acá; ver la
   > nota del Escenario B.
4. **Arrancá y verificá**: la app muestra **0.4.678** y los **agentes se reanudan**. Si usás Equipos,
   revisá sus permisos si venís de 0.4.659 o de antes (ver la nota del principio).
5. **Rollback** — te devuelve a **la versión que tenías** (el respaldo con fecha del paso 3 ES tu versión anterior).
   **Antes**, con 0.4.678 todavía abierta, usá **Archivo → «Preparar los stores de ASTRAL para una versión
   anterior…»** y después cerrala con «closing time»: sin ese paso 0.4.675 y 0.4.676 rechazan los stores de
   ASTRAL que 0.4.678 abrió.
   ```bash
   cd ~/Applications && cp -f Munder-Difflin-prev-<FECHA>.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   ```
   Usá el **nombre exacto** de tu respaldo. Y acá el respaldo de config del paso 1 pesa más que en el
   Escenario B: al volver estás retrocediendo **una o dos versiones** de estado escrito según de dónde vengas,
   así que si la app no arranca limpia restaurá también la config.

## Escenario C — Windows (portable o instalador NSIS)

> ✅ **0.4.678 sí trae Windows**, así que los pasos de abajo **aplican a esta versión**. Son **dos**
> artefactos, los dos **sin firmar** (SmartScreen te va a advertir → **«More info» → «Run anyway»**):
> un **instalador NSIS** `MSPC-0.4.678-win-x64-setup.exe` —**no** es de un solo clic: te
> deja **elegir el directorio** y **para quién instalar** («solo para mí», lo predeterminado, o
> para todos los usuarios, que pide permiso de administrador)— y un **portable**
> `MSPC-0.4.678-win-x64-portable.exe`, que no instala nada.
> ⚠️ **No se prueban en Windows real:** se construyen y verifican en Linux, así que lo de abajo es el
> procedimiento, no una prueba de campo. Tus datos viven en `%APPDATA%\munder-difflin` y **ninguno de
> los dos artefactos los toca**.

1. **Descargá y verificá** el artefacto contra su checksum, en PowerShell:
   ```powershell
   Get-FileHash MSPC-0.4.678-win-x64-setup.exe -Algorithm SHA256    # o …-portable.exe
   # comparalo con el hash dentro del .sha256 publicado
   ```
2. **Respaldo de la config**:
   ```powershell
   Copy-Item -Recurse "$env:APPDATA\munder-difflin" "$env:USERPROFILE\Desktop\munder-difflin-backup"
   ```
3. **Cerrá la app** con **«closing time»** (no «kill all & quit»); esperá a que cierre.
4. **Instalá / ejecutá el build nuevo** (en la advertencia de SmartScreen: **«More info» → «Run
   anyway»**). Guardá el ejecutable/instalador anterior por si necesitás revertir.
   - **Instalador NSIS** (`…-setup.exe`): ejecutalo; actualiza en el mismo lugar.
   - **Portable** (`…-portable.exe`): renombrá el viejo y poné el nuevo en su lugar; no instala nada.
5. **Arrancá y verificá**: la app muestra la versión **0.4.678** y los agentes se reanudan. Si usás
   Equipos, revisá sus permisos si venís de 0.4.659 o de antes (ver la nota del principio).
6. **Firewall de Windows (solo si usás Equipos; cambió en 0.4.665).** Equipos necesita que Windows deje
   entrar UDP y TCP en su puerto (53318 salvo que lo cambies). Desde 0.4.665 la regla vale en **todas las
   redes, Pública incluida**: Windows pone como Pública cada red nueva, y la regla anterior (solo redes
   privadas y de trabajo) no dejaba llegar el emparejamiento.
   - Si instalaste **para todos los usuarios**, el instalador reemplaza la regla anterior por la nueva
     (y la quita al desinstalar).
   - Si instalaste **solo para vos** o usás el **portable**, nada corrió como administrador: al
     prender Equipos, la app comprueba la regla y, si falta o no cubre la red en la que estás (por
     ejemplo, la de 0.4.659 a 0.4.664 en una red Pública), te lo dice arriba de todo en la sección de
     Equipos con un botón que la reemplaza pidiendo permiso **una vez**.
   - Si una desinstalación «solo para vos» no puede quitar la regla que agregó la app (no corre como
     administrador), queda con el nombre «Michael Scott Paper Company (Teams)» en «Firewall de Windows
     Defender con seguridad avanzada» → Reglas de entrada, y se borra a mano.
7. **Rollback**: reinstalá/reemplazá con el ejecutable anterior y restaurá `%APPDATA%\munder-difflin`
   desde el respaldo.

---

## Problema conocido — la ventana desaparece (KDE/KWin, Wayland)

En raras ocasiones, **KDE/KWin bajo Wayland cierra Munder Difflin/MSPC** cuando su hilo principal se
traba bajo carga pesada (se vio **justo después de restaurar un equipo grande**; también le pasaba a
0.4.6). **Síntoma: la ventana desaparece.**

- **Solución**: **volvé a abrir la app desde el menú/lanzador**; los agentes se reanudan solos.
- Desde la 0.4.647, la app **registra estos trabones** (`main-stall` en `log.jsonl`) para encontrar la causa.
- **Workaround opcional**: agregá `--ozone-platform=x11` a la línea `Exec=` del lanzador (corre bajo
  XWayland). **Costo**: se pierde el HiDPI/escalado fraccional nativo.

## Nota para instalaciones con agentes en más de una cuenta de Claude

Hasta la 0.4.655 inclusive, un agente al que le asignaste una **cuenta que no es la predeterminada**
empezaba **sesión nueva en cada arranque** de la app: su historial se guardaba en la carpeta de su
cuenta, pero la app lo buscaba en la de la cuenta predeterminada. No había ningún mensaje de error.
Desde la 0.4.656 se busca en la carpeta correcta y esos agentes retoman su sesión como el resto.

Esto **no requiere ninguna acción tuya** y no migra ni mueve archivos: cambia dónde mira la app. Las
sesiones que ya se perdieron no se recuperan — lo que se arregla es de acá en adelante. Si querés
confirmarlo, después de actualizar buscá en el log líneas que empiecen con `[resume]`: si alguna
sigue apareciendo, ahora **nombra las carpetas donde buscó**, y ese dato es el que hay que reportar.

## Vía automatizada (opcional, herramienta interna del proyecto)

Dos scripts hacen todo esto sin manos, pensados para **este** entorno (reanudan una colmena de
agentes, gestionan lanzadores). Si actualizás **tu propia** instalación sin ese contexto, **usá los
pasos manuales de arriba**.

- `cutover-046-to-mspc.sh` — de **0.4.6 → MSPC**. · `update-mspc.sh` — de **MSPC → MSPC**.

**Requisitos**: sesión **`systemd --user`**, `git`, `setsid`, y una **pantalla X (`DISPLAY`)** (el
*smoke test* abre la app unos segundos antes de tocar nada). Corren **fuera** de cualquier sandbox.
Ambos hacen respaldo, esperan tu clic en «closing time», reemplazan en el mismo path, verifican el
arranque y **revierten solos** ante cualquier fallo.

**Advertencia conocida (t-562q)**: en una corrida el MSPC lanzado como *service* murió una vez apenas
después de un update exitoso (`Fatal Wayland communication error: Connection reset`) — es el mismo
**problema conocido de KDE/KWin** de arriba: reabrilo desde el lanzador (retoma el lock del pid
muerto). Los scripts ahora **verifican que la app siga viva después del update** (t-562s).

---
---

# English

> **Version:** this release **bumps the number to 0.4.682**, and again there is **Linux and
> Windows**. Verify the update by the **version** the app shows (0.4.678) and also by the **file
> name** and its **sha256**.
> **This batch ships three artifacts**, all three **unsigned**: for Linux the **x86_64 AppImage**
> (`MSPC-0.4.678-linux-x86_64.AppImage`), and for Windows an **NSIS installer**
> (`MSPC-0.4.678-win-x64-setup.exe`) and a **portable**
> (`MSPC-0.4.678-win-x64-portable.exe`) — see **Scenario C**.
> **The names carry no commit hash:** they are exactly the ones above, and all three start
> with `MSPC-`.
>
> **Before updating to 0.4.678.** This is a **fixes** release: on Windows, a background agent's status no longer
> freezes and an agent's terminal gets the right `PATH`; the circuit breaker no longer pauses an agent that is
> running or waiting for the test suite; and every release is tied to the ASTRAL that `main` pins (see the
> CHANGELOG). There are no new update steps. **Going back to 0.4.677** needs no extra step. **Going back to
> 0.4.676 or earlier** does: first, with 0.4.678 open, use **File → "Prepare ASTRAL stores for an older
> version…"**; without that step those versions refuse the ASTRAL stores 0.4.678 opened.
>
> **If a machine ran 0.4.670 or 0.4.671:** you can install 0.4.678 directly. Back up
> `~/.config/munder-difflin` first. 0.4.678 does not use the files those versions added (`authority.key`,
> `config.seal.json`, `router-hmac.key`, `audit.jsonl`). Teams: 0.4.670 moved the list of paired teams out
> of the hive; 0.4.678 does not see it, so every team has to be paired again.
>
> **0.4.670 and 0.4.671 are frozen:** 0.4.678 continues the 0.4.668 line (through 0.4.673, 0.4.674, 0.4.675, 0.4.676 and 0.4.677) and does not carry their changes (0.4.668 went straight to 0.4.673; 0.4.669 and 0.4.672 do not exist).
> **There is no 0.4.666 either:** it was skipped on purpose (0.4.665 was followed by 0.4.667).
>
> **Scenario B assumes you are already on 0.4.677.** If you are coming from **0.4.676 or 0.4.675**
> you are skipping one or two [`CHANGELOG`](../CHANGELOG.md) sections, and **Scenario B2** is the one
> for you — it says which to read. **The 0.4.677, 0.4.676, 0.4.675, 0.4.674, 0.4.673, 0.4.668 and 0.4.667 sections ask nothing of you, 0.4.665 only asks something on Windows if you use Teams** (the Firewall rule, see the
> note below), **0.4.664 only asks you to update Claude Code if you will use Sonnet 5.5** (see the note
> below), **0.4.663, 0.4.662 and 0.4.661 ask nothing of you, 0.4.660 only asks you to review the Teams
> permissions** (see the note below), **and 0.4.659, 0.4.658 and 0.4.657 ask nothing of you** (on Windows, 0.4.659 adds Scenario C's Firewall
> step). The one that **may
> ask something** is **0.4.656** (agents on a second Claude account: sessions already lost are
> rescued by hand, and those files do not live forever), and you only need it **if you are coming
> from 0.4.655 or earlier**.
>
> **And if you are coming from 0.4.654 or earlier, do not pick up a 0.4.655 "on the way":** 0.4.655 packages
> built before its addendum **do not start on a real configuration**, and the version number does not
> tell them apart. Go straight to 0.4.678.
>
> **Since 0.4.665, on Windows, if you use Teams: the Firewall rule covers every network, Public included**
> (Windows puts every new network on Public, and with the previous rule pairing never got through).
> The all-users installer replaces it by itself; with an "only for me" install or the portable, the
> app says so at the top of the Teams section and its button replaces the rule, asking for
> permission **once** (see Scenario C, step 6). On Linux there is nothing to do.
>
> **Claude Sonnet 5.5 needs Claude Code 2.1.284 or newer.** From 0.4.664 the model picker offers
> Sonnet 5.5, but an older Claude Code does not recognize it: before picking it for an agent, update
> Claude Code (`claude update`) and confirm with `claude --version`. No model was removed: the older
> ones sit under "Show older" in the picker, and agents already using them keep working as before.
>
> **Since 0.4.660, only if you use Teams: pairing is now the permission** (it matters if you are
> coming from 0.4.659 or earlier). Up to 0.4.659 two machines could pair and then not send each other anything, because the cross-team permissions shipped off and
> nothing said so. From 0.4.660, pairing turns them on. **If you already have paired teams, the
> first launch of 0.4.660 or later turns them on once:** "Exchange status and findings with paired teams",
> "Send work to a paired team", **"Accept work from a paired team"** and, on each paired team, "Allow
> this peer to coordinate work". If you do not want one, turn it off in **Settings > Team** after that
> launch: it does not turn itself back on (pairing a new team does turn them on again). The
> **emergency stop** is never touched.

Munder Difflin 0.4.678 is an **in-place update** of your existing install. It uses the **same config
folder, database and secrets** as the previous version — it migrates and copies nothing, it only
replaces the executable. The new and old apps share one identity, so **they must never run at once**.

| OS | Config folder |
|---|---|
| Linux | `~/.config/munder-difflin` |
| Windows | `%APPDATA%\munder-difflin` (i.e. `C:\Users\<you>\AppData\Roaming\munder-difflin`) |

It holds `config.json`, `harness.db` (your database) and the secrets. **Back it up before updating** in
all three scenarios.

## Golden rule when closing

The app has no unattended quit: when asked to close it shows the **"QUITTING NOW?"** dialog with two
buttons.

- Click **"closing time"** (the clock button): agents save their work, acknowledge, and the app closes
  by itself. **Wait** for it to close on its own.
- Do **NOT** click **"kill all & quit"**: that kills the agents without saving.

---

## Scenario A — From Munder Difflin 0.4.6 (AppImage) on Linux

1. **Back up the config** (skip the caches):
   ```bash
   tar --exclude='Cache' --exclude='Code Cache' --exclude='GPUCache' --exclude='Singleton*' \
       -czf ~/munder-difflin-config-backup-$(date +%Y%m%d).tar.gz -C ~/.config munder-difflin
   ```
2. **Close 0.4.6** with **"closing time"** (not "kill all"). Wait for it to close.
3. **Verify the download**, then **keep the old** and **put the new at the same path**. Check the
   downloaded file against its checksum in **its own folder** (where the name matches the published
   `.sha256`):
   ```bash
   cd ~/Downloads
   sha256sum -c MSPC-0.4.678-linux-x86_64.AppImage.sha256   # must print: ... OK
   ```
   Only then install:
   ```bash
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage          # back up the old one
   cp -f ~/Downloads/MSPC-0.4.678-linux-x86_64.AppImage Munder-Difflin.AppImage  # the new build
   chmod +x Munder-Difflin.AppImage
   ```
   Replacing **at the same path** keeps your launcher and the `munderdifflin://` handler intact.
4. **First launch**: open the app from your usual launcher/icon.
5. **Verify**:
   - The app shows version **0.4.678** (Settings / About).
   - Your agents come back **resumed** (they pick up their session, not a fresh one).
6. **Roll back** (if something went wrong):
   ```bash
   # close the new app (closing time), then:
   cd ~/Applications && cp -f Munder-Difflin-prev-*.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   rm -rf ~/.config/munder-difflin && tar -xzf ~/munder-difflin-config-backup-*.tar.gz -C ~/.config
   # reopen the app
   ```

## Scenario B — From MSPC 0.4.677 on Linux

A normal version update (**0.4.677 → 0.4.678**). MSPC already uses
`~/.config/munder-difflin`, so you just replace the AppImage at the same path. This scenario
covers that one jump and nothing else.

1. **Back up the config** (same command as A). This backup is the other half of the rollback:
   keep it until you have confirmed 0.4.678 is good.
2. **Close 0.4.677** with **"closing time"**.
3. **Verify the download, keep the old (dated), put the new at the same path**:
   ```bash
   cd ~/Downloads && sha256sum -c MSPC-0.4.678-linux-x86_64.AppImage.sha256   # must print: ... OK
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage
   cp -f ~/Downloads/MSPC-0.4.678-linux-x86_64.AppImage Munder-Difflin.AppImage
   chmod +x Munder-Difflin.AppImage
   ```
   > **If your machine has the signed channel** (i.e.
   > `~/.local/share/mspc-release/verify-and-update.sh` exists): instead of the commands above you
   > can verify and install the bundle received over LocalSend with that script — first
   > `verify-and-update.sh <received-folder>` (verify only, changes nothing), then with `--run`
   > (performs this same replacement, signature-verified, with an automatic backup). If the
   > script is not there, use the commands above.
4. **Launch and verify**: the app shows **0.4.678** and the **agents resume**.
5. **Roll back** (if something went wrong) — it returns you to **0.4.677** (the dated backup
   from step 3 IS your previous version). 0.4.677 already understands the ASTRAL stores 0.4.678 opened: no step
   is needed first.
   ```bash
   cd ~/Applications && cp -f Munder-Difflin-prev-<DATE>.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   ```
   Use the **exact name** of the backup you created in step 3 (a machine that has been updating
   for a while may hold several `Munder-Difflin-prev-*.AppImage`; A's glob-style rollback is only
   safe when there is exactly one). If the app does not come up clean after the rollback, also
   restore the config backup from step 1: 0.4.677 may not understand state 0.4.678 already wrote.

## Scenario B2 — From MSPC 0.4.675 or 0.4.676 on Linux (skipping one or two releases)

Mechanically this is identical to Scenario B: you replace the AppImage at the same path and nothing
else. What differs is **how many releases you skip** — **0.4.676 → 0.4.678** skips one (0.4.677) and
**0.4.675 → 0.4.678** skips two — so there are things Scenario B does not tell you.

**First, read the [`CHANGELOG`](../CHANGELOG.md) sections you skipped.**

- **You need the 0.4.677 section in both cases.** It has the Claude-accounts fix and ASTRAL as the default
  version control. It asks nothing of you to update; going back does (step 5).
- **You need the 0.4.676 section only if you are coming from 0.4.675 or earlier, and it asks nothing of you.** There, closing time no longer
  waits for agents you paused, cards record when they were finished, finished cards leave the ASK ME
  board, and the packages are lighter.
- **You need the 0.4.675 section only if you are coming from 0.4.674 or earlier, and it asks nothing of you.** There, the window fits small
  screens and can be resized, Teams retries by itself when the pairing port is busy, the app says when
  an engine CLI is missing or not signed in, and an agent no longer stays stuck on a nudge typed into
  its terminal but never sent.
- **You need the 0.4.674 section only if you are coming from 0.4.673 or earlier, and it asks nothing of you** (except that, on the first
  start, `done` cards idle for 7 days move to `tasks-archive.json`; nothing is lost). There, a stale
  `HEAD.lock` no longer blocks hive commits, git's `gc` runs inside the commit, an outbox message with
  line breaks is repaired instead of quarantined, and old finished cards are archived.
- **You need the 0.4.673 section only if you are coming from 0.4.668 or earlier, and it asks nothing of you** (except on a machine that ran
  0.4.670 or 0.4.671, see the note at the top). There, the agents' instructions recommend always going
  through the god to talk to another team, stopping an agent can no longer kill someone else's
  processes, and a Slack outage no longer hangs the app.
- **You need the 0.4.668 section only if you are coming from 0.4.667 or earlier, and it asks nothing of you.** There, each agent has at
  most one "terminal is stuck" card, answering or dismissing it pauses the agent, and it shows as
  PAUSED with Resume on its control strip.
- **You need the 0.4.667 section only if you are coming from 0.4.665 or earlier, and it asks nothing of you.** There, each account shows
  who is logged in next to a name you give it ("Work · ana@example.com"), the name is set in the same
  step as the login, and from Codex the app reads only the email.
- **You need the 0.4.665 section only if you are coming from 0.4.664 or earlier, and it only asks something on Windows if you use Teams**
  (replace the Firewall rule once, see Scenario C, step 6). There, pairing started closing with one
  click on each side, "Search for teams" appeared, messages stopped asking for a permission nobody
  could see, and the Firewall rule started covering every network.
- **You need the 0.4.664 section only if you are coming from 0.4.663 or earlier, and it only asks you to update Claude Code if you will
  use Sonnet 5.5** (see the note at the top). There, the model catalog was brought up to date (Sonnet
  5.5 among others), older models moved under "Show older" without being removed, and the cost
  counter started using the right prices.
- **You need the 0.4.663 section only if you are coming from 0.4.662 or earlier, and it asks nothing of you.** There, pairing by address
  started saying when the address is written wrong, the Spanish texts got their accents back, and a
  team's presence stopped depending on a failure from before the current attempt.
- **You need the 0.4.662 section only if you are coming from 0.4.661 or earlier, and it asks nothing of you.** There, the Teams card
  started saying how much the network scan looked at (and that a machine may be missing), "Team
  communication" off started stopping the greeting and the scan too, and presence greetings stopped
  overlapping.
- **You need the 0.4.661 section only if you are coming from 0.4.660 or earlier, and it asks nothing of you.** There, teams started
  finding each other even when the network blocks announcements (a signed TCP greeting every 15
  seconds and a local network scan every 5 minutes), stopping cuts that search at once, and each
  paired team's card got "Offload a task…".
- **You need the 0.4.660 section only if you are coming from 0.4.659 or earlier, and all it asks is a permissions review if you use
  Teams** (see the note at the top). There, paired teams started messaging each other, "sent" came
  to mean the other team received it, pairing started granting the permissions, and the emergency
  stop started holding incoming messages too.
- **You need the 0.4.659 section only if you are coming from 0.4.658 or earlier, and on Linux it asks nothing of you.** There, turning
  cross-team work off and on stopped blanking the app (for real this time), paired machines stopped
  turning "disconnected" after a few minutes, each paired team shows whether you can actually talk to
  it and if not why, messages to Codex and Kimi stopped piling up on a stuck prompt, and Settings
  stopped promising automatic updates. The Firewall rule is Windows-only (Scenario C, step 6).
- **You need the 0.4.658 section only if you are coming from 0.4.657 or earlier, and it asks nothing of you.** There, turning
  cross-team work off stopped turning the whole app black (a screen that says what failed instead of
  black; the underlying cause was only fully fixed in 0.4.659), you can pair by typing the other
  machine's IP, the teams panel says why it finds nobody, and each agent window's X opens a menu
  instead of deleting or closing for you.
- **You need the 0.4.657 section only if you are coming from 0.4.656 or earlier (seventeen jumps or more), and it asks nothing of you either.** There, agents stopped
  sitting for hours with a command typed into the terminal and never sent; the **second Claude
  account** work continued into skills and usage (skills installed under a non-default profile now
  appear in the list, and consumption is read from the agent's account rather than the default one);
  the teams layer stopped inventing a cause when a query never ran; and a message to an agent that
  does not exist no longer disappears quietly.
- **If you are coming from 0.4.655 or earlier** (eighteen jumps or more), also read the **0.4.656
  section**: it is the only one that **may ask something of you**: it fixed agents on a **second Claude account** starting a fresh
  session on every launch. Conversations already lost **do not resume by themselves** — you rescue one
  by hand, pasting the old session id into *resume session*. **Do it sooner rather than later:** those
  files are managed by Claude's own tool and they do not live forever. Also in that section: the org
  key is write-once and can now be removed with a button, a failed save no longer looks like a
  successful one, and an AI Engines field no longer shows something other than what was saved.

**Second, if you are coming from 0.4.654 or earlier, do not pick up a 0.4.655 "on the way".** 0.4.655 packages
built before its addendum **do not start with a real configuration**, and the version number does not
tell them apart. Go straight to 0.4.678.

The steps are Scenario B's five, with these commands:

1. **Back up the config** (same command as in A). Keep it until 0.4.678 is confirmed good.
2. **Close the version you are on** (0.4.675 or 0.4.676) with **"closing time"**.
3. **Verify the download, keep the old one (dated), put the new one at the same path**:
   ```bash
   cd ~/Downloads && sha256sum -c MSPC-0.4.678-linux-x86_64.AppImage.sha256   # must print: ... OK
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage
   cp -f ~/Downloads/MSPC-0.4.678-linux-x86_64.AppImage Munder-Difflin.AppImage
   chmod +x Munder-Difflin.AppImage
   ```
   > The signed channel (`~/.local/share/mspc-release/verify-and-update.sh`) works here too; see the
   > note in Scenario B.
4. **Start it and check**: the app shows **0.4.678** and the **agents resume**. If you use Teams,
   review its permissions if you are coming from 0.4.659 or earlier (see the note at the top).
5. **Rollback** — takes you back to **the version you were on** (the dated backup from step 3 IS your previous version).
   **First**, with 0.4.678 still open, use **File → "Prepare ASTRAL stores for an older version…"**, then close it
   with "closing time": without that step 0.4.675 and 0.4.676 refuse the ASTRAL stores 0.4.678 opened.
   ```bash
   cd ~/Applications && cp -f Munder-Difflin-prev-<DATE>.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   ```
   Use your backup's **exact name**. And here the step-1 config backup matters more than in Scenario B:
   going back rewinds **one or two releases** of written state depending on where you came from, so if the app does not
   start clean, restore the config as well.

## Scenario C — Windows (portable or NSIS installer)

> ✅ **0.4.678 does ship Windows**, so the steps below **do apply to this version**. Two artifacts,
> both **unsigned** (SmartScreen will warn → **"More info" → "Run anyway"**): an **NSIS installer**
> `MSPC-0.4.678-win-x64-setup.exe` — **not** one-click: it lets you **choose the directory**
> and **who to install for** ("only for me", the default, or all users, which asks for
> administrator permission) — and a **portable** `MSPC-0.4.678-win-x64-portable.exe`, which
> installs nothing.
> ⚠️ **They are not tested on real Windows:** they are built and verified on Linux, so what follows is
> the procedure, not a field test. Your data lives in `%APPDATA%\munder-difflin` and **neither
> artifact touches it**.

1. **Download and verify** the artifact against its checksum, in PowerShell:
   ```powershell
   Get-FileHash MSPC-0.4.678-win-x64-setup.exe -Algorithm SHA256    # or …-portable.exe
   # compare it to the hash inside the published .sha256
   ```
2. **Back up the config**:
   ```powershell
   Copy-Item -Recurse "$env:APPDATA\munder-difflin" "$env:USERPROFILE\Desktop\munder-difflin-backup"
   ```
3. **Close the app** with **"closing time"** (not "kill all & quit"); wait for it to close.
4. **Install / run the new build** (on the SmartScreen warning: **"More info" → "Run anyway"**). Keep
   the previous executable/installer in case you roll back.
   - **NSIS installer** (`…-setup.exe`): run it; it updates in place.
   - **Portable** (`…-portable.exe`): rename the old one and drop the new one in its place; nothing is
     installed.
5. **Launch and verify**: the app shows version **0.4.678** and the agents resume. If you use Teams,
   review its permissions if you are coming from 0.4.659 or earlier (see the note at the top).
6. **Windows Firewall (only if you use Teams; changed in 0.4.665).** Teams needs Windows to let UDP and TCP
   in on its port (53318 unless you changed it). From 0.4.665 the rule covers **every network, Public
   included**: Windows puts every new network on Public, and the previous rule (private and work
   networks only) kept pairing from getting through.
   - If you installed **for all users**, the installer replaces the previous rule with the new one (and
     removes it on uninstall).
   - If you installed **only for you** or use the **portable**, nothing ran as administrator: when
     Teams starts, the app checks the rule and, if it is missing or does not cover the network you are
     on (for example, the 0.4.659 to 0.4.664 rule on a Public network), says so at the top of the Teams
     section with a button that replaces it, asking for permission **once**.
   - If an "only for me" uninstall cannot remove the rule the app added (it does not run as
     administrator), it stays as "Michael Scott Paper Company (Teams)" under "Windows Defender
     Firewall with Advanced Security" → Inbound Rules, and is deleted by hand.
7. **Roll back**: reinstall/replace with the previous executable and restore `%APPDATA%\munder-difflin`
   from the backup.

---

## Known issue — the window vanishes (KDE/KWin, Wayland)

Rarely, **KDE/KWin under Wayland closes Munder Difflin/MSPC** when its main thread stalls under heavy
load (seen **right after a big team restore**; it happened to 0.4.6 too). **Symptom: the window
vanishes.**

- **Fix**: **open the app again from the menu/launcher**; the agents resume on their own.
- Since 0.4.647, the app **logs these stalls** (`main-stall` in `log.jsonl`) to find the cause.
- **Optional workaround**: add `--ozone-platform=x11` to the launcher's `Exec=` line (runs under
  XWayland). **Cost**: you lose native HiDPI / fractional scaling.

## Note for installs with agents on more than one Claude account

Up to and including 0.4.655, an agent assigned a **non-default account** started a **fresh session on
every app start**: its history was written under its own account's directory, but the app looked for
it under the default account's. Nothing errored. From 0.4.656 the lookup uses the right directory and
those agents resume like everyone else.

This needs **no action from you** and migrates nothing — it changes where the app looks. Sessions
already lost stay lost; what is fixed is from here on. To confirm after updating, look for `[resume]`
lines in the log: if one still appears, it now **names the directories it searched**, and that is the
detail worth reporting.

## Automated path (optional, project-internal tooling)

Two scripts do all this hands-free, built for **this** environment (they resume a hive of agents,
manage launchers). If you're updating **your own** install without that context, **use the manual steps
above**.

- `cutover-046-to-mspc.sh` — from **0.4.6 → MSPC**. · `update-mspc.sh` — from **MSPC → MSPC**.

**Requirements**: a **`systemd --user`** session, `git`, `setsid`, and an **X display (`DISPLAY`)** (the
smoke test opens the app for a few seconds before anything is touched). They run **outside** any
sandbox. Both back up, wait for your "closing time" click, replace in place, verify the launch, and
**roll back automatically** on any failure.

**Known caveat (t-562q)**: in one run the service-launched MSPC died once right after a successful
update (`Fatal Wayland communication error: Connection reset`) — the same **KDE/KWin known issue**
above: reopen it from the launcher (it reclaims the dead pid's lock). The scripts now **verify the app
stays alive after an update** (t-562s).
