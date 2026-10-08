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
- La terminal de los agentes se desplaza con un dedo en pantallas táctiles, con inercia al soltar; en
  programas de pantalla completa (alt-screen) el gesto llega como rueda del mouse. Mouse, lápiz y rueda
  no cambian (t-2012, Kevin).
- Paquetes más livianos: ya no llevan el código fuente de SQLite (`better-sqlite3/deps`, unos 10 MB)
  en ninguna plataforma (t-2019), y el paquete de Mac ya no lleva los archivos nativos de Linux y Windows
  (unos 15 MB) (t-2013).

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
- The agent terminal scrolls with one finger on touchscreens, with a flick on release; in full-screen
  (alt-screen) programs the gesture arrives as mouse-wheel input. Mouse, pen and wheel are unchanged
  (t-2012, Kevin).
- Lighter packages: no platform ships SQLite's source code any more (`better-sqlite3/deps`, about
  10 MB) (t-2019), and the Mac package no longer carries the Linux and Windows native files (about
  15 MB) (t-2013).
