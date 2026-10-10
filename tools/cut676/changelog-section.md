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
