# 0.4.677 cut: docs/UPDATING.md 0.4.676 -> 0.4.677, still on the 0.4.668 line (0.4.670/0.4.671 frozen).
# tools/cut676/updating.py one step on: every 0.4.676 becomes @@N@@ first; the sites where 0.4.675 meant "the version
# you are on" become @@P@@ (= 0.4.676). B2 now covers 0.4.674 or 0.4.675 (skipping one or two); the 0.4.675 bullet
# becomes "only if you come from 0.4.674 or earlier" and a 0.4.676 bullet joins "in both cases"; jump counts +1.
# The "before you update" paragraph is replaced whole from before-es.md / before-en.md (it carries the way back to
# 0.4.676: the File-menu lease rollback, god's D2).
# Run from the repo root BEFORE tools/cut/cut.sh (which only asserts the title). Every rep() asserts its count.
import io, os
HERE = os.path.dirname(os.path.abspath(__file__))
p='docs/UPDATING.md'; s=io.open(p,encoding='utf-8').read()
def rep(a,b,n=1):
    global s
    c=s.count(a); assert c==n,(c,n,a[:120]); s=s.replace(a,b)
assert '@@' not in s
s=s.replace('0.4.676','@@N@@')
def para(start, nxt, new):
    global s
    assert s.count(start)==1, start
    i=s.index(start); j=s.index('>\n'+nxt, i)
    s=s[:i]+new.rstrip('\n')+'\n'+s[j:]
para('> **Antes de actualizar a @@N@@.**', '> **Si una máquina corrió 0.4.670 o 0.4.671:**', io.open(os.path.join(HERE,'before-es.md'),encoding='utf-8').read())
para('> **Before updating to @@N@@.**', '> **If a machine ran 0.4.670 or 0.4.671:**', io.open(os.path.join(HERE,'before-en.md'),encoding='utf-8').read())
# frozen line (ES / EN)
rep('@@N@@ sigue la línea de 0.4.668 (vía 0.4.673, 0.4.674 y 0.4.675) y no trae sus cambios', '@@N@@ sigue la línea de 0.4.668 (vía 0.4.673, 0.4.674, 0.4.675 y @@P@@) y no trae sus cambios')
rep('@@N@@ continues the 0.4.668 line (through 0.4.673, 0.4.674 and 0.4.675) and does not carry their changes', '@@N@@ continues the 0.4.668 line (through 0.4.673, 0.4.674, 0.4.675 and @@P@@) and does not carry their changes')
# header (ES / EN)
rep('> **El Escenario B asume que ya estás en 0.4.675.** Si venís de **0.4.674 o de 0.4.673** te estás',
    '> **El Escenario B asume que ya estás en @@P@@.** Si venís de **0.4.675 o de 0.4.674** te estás')
rep('**Las secciones 0.4.675, 0.4.674, 0.4.673, 0.4.668 y 0.4.667 no te piden ninguna acción,', '**Las secciones @@P@@, 0.4.675, 0.4.674, 0.4.673, 0.4.668 y 0.4.667 no te piden ninguna acción,')
rep('> **Scenario B assumes you are already on 0.4.675.** If you are coming from **0.4.674 or 0.4.673**',
    '> **Scenario B assumes you are already on @@P@@.** If you are coming from **0.4.675 or 0.4.674**')
rep('**The 0.4.675, 0.4.674, 0.4.673, 0.4.668 and 0.4.667 sections ask nothing of you,', '**The @@P@@, 0.4.675, 0.4.674, 0.4.673, 0.4.668 and 0.4.667 sections ask nothing of you,')
# Scenario B (ES / EN)
rep('## Escenario B — Desde MSPC 0.4.675 en Linux','## Escenario B — Desde MSPC @@P@@ en Linux')
rep('## Scenario B — From MSPC 0.4.675 on Linux','## Scenario B — From MSPC @@P@@ on Linux')
rep('(**0.4.675 → @@N@@**)','(**@@P@@ → @@N@@**)', 2)
rep('2. **Cerrá 0.4.675** con','2. **Cerrá @@P@@** con')
rep('2. **Close 0.4.675** with','2. **Close @@P@@** with')
rep('te devuelve a **0.4.675**','te devuelve a **@@P@@**')
rep('it returns you to **0.4.675**','it returns you to **@@P@@**')
rep('0.4.675 puede no entender estado que @@N@@ ya escribió','@@P@@ puede no entender estado que @@N@@ ya escribió')
rep('0.4.675 may not understand state @@N@@ already wrote','@@P@@ may not understand state @@N@@ already wrote')
# Scenario B2 (ES)
rep('## Escenario B2 — Desde MSPC 0.4.673 o 0.4.674 en Linux','## Escenario B2 — Desde MSPC 0.4.674 o 0.4.675 en Linux')
rep('**0.4.674 → @@N@@** se salta una (la 0.4.675), y\n**0.4.673 → @@N@@** se salta dos',
    '**0.4.675 → @@N@@** se salta una (la @@P@@), y\n**0.4.674 → @@N@@** se salta dos')
rep('- **La sección 0.4.675 la necesitás en los dos casos, y no te pide ninguna acción.** Ahí la ventana entra en',
    '- **La sección @@P@@ la necesitás en los dos casos, y no te pide ninguna acción.** Ahí «closing time» ya no\n'
    '  espera a los agentes que pausaste, las tarjetas guardan cuándo se terminaron, las terminadas salen del\n'
    '  tablero PREGUNTAME, y los paquetes pesan menos.\n'
    '- **La sección 0.4.675 la necesitás sólo si venís de 0.4.674 o de antes, y no te pide ninguna acción.** Ahí la ventana entra en')
rep('(dieciséis saltos o más)','(diecisiete saltos o más)')
rep('(quince saltos o más)','(dieciséis saltos o más)')
rep('2. **Cerrá la versión que tenés** (0.4.673 o 0.4.674)','2. **Cerrá la versión que tenés** (0.4.674 o 0.4.675)')
# Scenario B2 (EN)
rep('## Scenario B2 — From MSPC 0.4.673 or 0.4.674 on Linux','## Scenario B2 — From MSPC 0.4.674 or 0.4.675 on Linux')
rep('**0.4.674 → @@N@@** skips one (0.4.675) and\n**0.4.673 → @@N@@** skips two',
    '**0.4.675 → @@N@@** skips one (@@P@@) and\n**0.4.674 → @@N@@** skips two')
rep('- **You need the 0.4.675 section in both cases, and it asks nothing of you.** There, the window fits small',
    '- **You need the @@P@@ section in both cases, and it asks nothing of you.** There, closing time no longer\n'
    '  waits for agents you paused, cards record when they were finished, finished cards leave the ASK ME\n'
    '  board, and the packages are lighter.\n'
    '- **You need the 0.4.675 section only if you are coming from 0.4.674 or earlier, and it asks nothing of you.** There, the window fits small')
rep('(sixteen jumps or more)','(seventeen jumps or more)')
rep('(fifteen jumps or more)','(sixteen jumps or more)')
rep('2. **Close the version you are on** (0.4.673 or 0.4.674)','2. **Close the version you are on** (0.4.674 or 0.4.675)')
# the way back needs the lease rollback FIRST (god's D2): Scenario B's rollback step says so (ES / EN)
rep('5. **Rollback** (si algo salió mal) — te devuelve a **@@P@@** (el respaldo con fecha del paso 3\n   ES tu versión anterior):',
    '5. **Rollback** (si algo salió mal) — te devuelve a **@@P@@** (el respaldo con fecha del paso 3\n   ES tu versión anterior). **Antes**, con @@N@@ todavía abierta, usá **Archivo → «Preparar los stores de\n   ASTRAL para una versión anterior…»** y después cerrala con «closing time»: sin ese paso @@P@@ rechaza los\n   stores de ASTRAL que @@N@@ abrió.')
rep('5. **Roll back** (if something went wrong) — it returns you to **@@P@@** (the dated backup\n   from step 3 IS your previous version):',
    '5. **Roll back** (if something went wrong) — it returns you to **@@P@@** (the dated backup\n   from step 3 IS your previous version). **First**, with @@N@@ still open, use **File → "Prepare ASTRAL\n   stores for an older version…"**, then close it with "closing time": without that step @@P@@ refuses the\n   ASTRAL stores @@N@@ opened.')
s=s.replace('@@N@@','0.4.677').replace('@@P@@','0.4.676')
assert '@@' not in s
io.open(p,'w',encoding='utf-8').write(s)
print('UPDATING.md rolled to 0.4.677')
