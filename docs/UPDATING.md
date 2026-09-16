# Actualizar Munder Difflin a 0.4.649 · Updating Munder Difflin to 0.4.649

> Este archivo se publica en el repositorio como `docs/UPDATING.md` y viaja con la release.
> Español primero; English below.

> **Versión:** esta release **sube el número a 0.4.649** (Linux). Podés verificar la actualización
> por el **número de versión** que muestra la app (0.4.649) y, además, por el **nombre del archivo**
> (lleva el hash del commit, `MSPC-0.4.649-<hash>-…`) y su **sha256**.
> **Windows** también es **0.4.649** en esta tanda (mismo cut tip, sin desfasaje): viene un
> **portable** y un **instalador NSIS**, ambos **sin firmar** — ver el Escenario C.

---

# Español

Munder Difflin 0.4.649 es una **actualización en el mismo lugar** de tu instalación existente. Usa la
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
   sha256sum -c MSPC-0.4.649-<hash>-linux-x86_64.AppImage.sha256   # debe imprimir: ... OK
   ```
   Recién ahí instalá:
   ```bash
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage             # respaldo del viejo
   cp -f ~/Descargas/MSPC-0.4.649-<hash>-linux-x86_64.AppImage Munder-Difflin.AppImage     # el build nuevo
   chmod +x Munder-Difflin.AppImage
   ```
   Al reemplazar **en el mismo path**, tu lanzador y el handler `munderdifflin://` siguen igual.
4. **Primer arranque**: abrí la app desde el mismo lanzador/ícono de siempre.
5. **Verificá**:
   - La app muestra la versión **0.4.649** (Ajustes / Acerca de).
   - Tus agentes vuelven **reanudados** (retoman su sesión, no empiezan de cero).
6. **Rollback** (si algo salió mal):
   ```bash
   # cerrá la app nueva (closing time), después:
   cd ~/Applications && cp -f Munder-Difflin-prev-*.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   rm -rf ~/.config/munder-difflin && tar -xzf ~/munder-difflin-config-backup-*.tar.gz -C ~/.config
   # reabrí la app
   ```

## Escenario B — Desde MSPC 0.4.646, 0.4.647 o 0.4.648 en Linux

Es una actualización de versión normal (**0.4.646 / 0.4.647 / 0.4.648 → 0.4.649**). MSPC ya usa
`~/.config/munder-difflin`, así que solo reemplazás el AppImage en el mismo path. Los pasos son los
mismos desde las tres versiones; la única diferencia real por versión de origen está marcada en el
paso 3.

1. **Respaldo de la config** (igual comando que en A). Este respaldo es la otra mitad del rollback:
   guardalo hasta confirmar que 0.4.649 quedó bien.
2. **Cerrá la versión instalada** con **«closing time»** (funciona igual en 0.4.646, 0.4.647 y
   0.4.648).
3. **Verificá la descarga, guardá el viejo (con fecha) y poné el nuevo en el mismo path**:
   ```bash
   cd ~/Descargas && sha256sum -c MSPC-0.4.649-<hash>-linux-x86_64.AppImage.sha256   # debe imprimir: ... OK
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage
   cp -f ~/Descargas/MSPC-0.4.649-<hash>-linux-x86_64.AppImage Munder-Difflin.AppImage
   chmod +x Munder-Difflin.AppImage
   ```
   > **Solo desde 0.4.648, si tu máquina tiene el canal firmado** (existe
   > `~/.local/share/mspc-release/verify-and-update.sh`): en vez de los comandos de arriba podés
   > verificar e instalar el paquete recibido por LocalSend con ese script — primero
   > `verify-and-update.sh <carpeta-recibida>` (solo verifica, no cambia nada) y después con
   > `--run` (hace este mismo reemplazo, con firma verificada y respaldo automático). En 0.4.646 y
   > 0.4.647 ese canal no existe: usá los comandos de arriba.
4. **Arrancá y verificá**: la app muestra **0.4.649** y los **agentes se reanudan**.
5. **Rollback** (si algo salió mal) — te devuelve a **la versión desde la que venís** (0.4.646,
   0.4.647 o 0.4.648: el respaldo con fecha del paso 3 ES tu versión anterior):
   ```bash
   cd ~/Applications && cp -f Munder-Difflin-prev-<FECHA>.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   ```
   Usá el **nombre exacto** del respaldo que creaste en el paso 3 (una máquina que viene
   actualizando puede tener varios `Munder-Difflin-prev-*.AppImage`; el glob del rollback de A
   sirve solo cuando hay uno). Si después del rollback la app no arranca limpia, restaurá también
   el respaldo de config del paso 1: una versión más vieja puede no entender estado que 0.4.649
   ya escribió, y cuanto más vieja la versión de origen (0.4.646 es la más lejana), más probable.

## Escenario C — Windows (portable o instalador NSIS)

> ⚠️ **Windows es 0.4.649, mismo cut tip que Linux.** Vienen **dos** artefactos, ambos **sin firmar**
> (SmartScreen te va a advertir → **«More info» → «Run anyway»**): un **portable**
> `MSPC-0.4.649-<hash>-win-x64-portable.exe` y un **instalador NSIS**
> `MSPC-0.4.649-<hash>-win-x64-setup.exe`. **NO lo probamos en Windows real** (construido/verificado en
> Linux). Elegí uno.

1. **Descargá y verificá** el artefacto contra su checksum, en PowerShell:
   ```powershell
   Get-FileHash MSPC-0.4.649-<hash>-win-x64-setup.exe -Algorithm SHA256    # o …-portable.exe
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
5. **Arrancá y verificá**: la app muestra la versión **0.4.649** y los agentes se reanudan.
6. **Rollback**: reinstalá/reemplazá con el ejecutable anterior y restaurá `%APPDATA%\munder-difflin`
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

> **Version:** this release **bumps the number to 0.4.649** on **both** Linux and Windows (same cut
> tip, no skew). Verify the update by the **version** the app shows (0.4.649) and also by the **file
> name** (it carries the commit hash, `MSPC-0.4.649-<hash>-…`) and its **sha256**. Windows ships a
> portable and an NSIS installer, both unsigned — see Scenario C.

Munder Difflin 0.4.649 is an **in-place update** of your existing install. It uses the **same config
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
   sha256sum -c MSPC-0.4.649-<hash>-linux-x86_64.AppImage.sha256   # must print: ... OK
   ```
   Only then install:
   ```bash
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage          # back up the old one
   cp -f ~/Downloads/MSPC-0.4.649-<hash>-linux-x86_64.AppImage Munder-Difflin.AppImage  # the new build
   chmod +x Munder-Difflin.AppImage
   ```
   Replacing **at the same path** keeps your launcher and the `munderdifflin://` handler intact.
4. **First launch**: open the app from your usual launcher/icon.
5. **Verify**:
   - The app shows version **0.4.649** (Settings / About).
   - Your agents come back **resumed** (they pick up their session, not a fresh one).
6. **Roll back** (if something went wrong):
   ```bash
   # close the new app (closing time), then:
   cd ~/Applications && cp -f Munder-Difflin-prev-*.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   rm -rf ~/.config/munder-difflin && tar -xzf ~/munder-difflin-config-backup-*.tar.gz -C ~/.config
   # reopen the app
   ```

## Scenario B — From MSPC 0.4.646, 0.4.647 or 0.4.648 on Linux

A normal version update (**0.4.646 / 0.4.647 / 0.4.648 → 0.4.649**). MSPC already uses
`~/.config/munder-difflin`, so you just replace the AppImage at the same path. The steps are the
same from all three versions; the one real per-source difference is marked in step 3.

1. **Back up the config** (same command as A). This backup is the other half of the rollback:
   keep it until you have confirmed 0.4.649 is good.
2. **Close the installed version** with **"closing time"** (works the same on 0.4.646, 0.4.647
   and 0.4.648).
3. **Verify the download, keep the old (dated), put the new at the same path**:
   ```bash
   cd ~/Downloads && sha256sum -c MSPC-0.4.649-<hash>-linux-x86_64.AppImage.sha256   # must print: ... OK
   cd ~/Applications
   cp -p Munder-Difflin.AppImage Munder-Difflin-prev-$(date +%Y%m%d).AppImage
   cp -f ~/Downloads/MSPC-0.4.649-<hash>-linux-x86_64.AppImage Munder-Difflin.AppImage
   chmod +x Munder-Difflin.AppImage
   ```
   > **From 0.4.648 only, if your machine has the signed channel** (i.e.
   > `~/.local/share/mspc-release/verify-and-update.sh` exists): instead of the commands above you
   > can verify and install the bundle received over LocalSend with that script — first
   > `verify-and-update.sh <received-folder>` (verify only, changes nothing), then with `--run`
   > (performs this same replacement, signature-verified, with an automatic backup). On 0.4.646
   > and 0.4.647 that channel does not exist: use the commands above.
4. **Launch and verify**: the app shows **0.4.649** and the **agents resume**.
5. **Roll back** (if something went wrong) — it returns you to **the version you came from**
   (0.4.646, 0.4.647 or 0.4.648: the dated backup from step 3 IS your previous version):
   ```bash
   cd ~/Applications && cp -f Munder-Difflin-prev-<DATE>.AppImage Munder-Difflin.AppImage && chmod +x Munder-Difflin.AppImage
   ```
   Use the **exact name** of the backup you created in step 3 (a machine that has been updating
   for a while may hold several `Munder-Difflin-prev-*.AppImage`; A's glob-style rollback is only
   safe when there is exactly one). If the app does not come up clean after the rollback, also
   restore the config backup from step 1: an older version may not understand state 0.4.649
   already wrote, and the older the source version (0.4.646 is the farthest), the likelier.

## Scenario C — Windows (portable or NSIS installer)

> ⚠️ **Windows is 0.4.649, the same cut tip as Linux.** Two artifacts ship, both **unsigned**
> (SmartScreen will warn → **"More info" → "Run anyway"**): a **portable**
> `MSPC-0.4.649-<hash>-win-x64-portable.exe` and an **NSIS installer**
> `MSPC-0.4.649-<hash>-win-x64-setup.exe`. **We have not tested it on real Windows** (built/verified on
> Linux). Pick one.

1. **Download and verify** the artifact against its checksum, in PowerShell:
   ```powershell
   Get-FileHash MSPC-0.4.649-<hash>-win-x64-setup.exe -Algorithm SHA256    # or …-portable.exe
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
5. **Launch and verify**: the app shows version **0.4.649** and the agents resume.
6. **Roll back**: reinstall/replace with the previous executable and restore `%APPDATA%\munder-difflin`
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
