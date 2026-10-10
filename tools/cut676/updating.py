# 0.4.676 cut: docs/UPDATING.md 0.4.675 -> 0.4.676, still on the 0.4.668 line (0.4.670/0.4.671 frozen).
# Same moves as tools/cut675/updating675.py, one step on: every 0.4.675 becomes @@N@@ first; the sites where 0.4.674
# meant "the version you are on" become @@P@@ (= 0.4.675). B2 now covers 0.4.673 or 0.4.674 (skipping one or two);
# the 0.4.674 bullet becomes "only if you come from 0.4.673 or earlier" and a 0.4.675 bullet joins "in both cases";
# jump counts +1. The "before you update" paragraph is replaced whole from before-es.md / before-en.md.
# Run from the repo root BEFORE tools/cut/cut.sh (which only asserts the title). Every rep() asserts its count.
import io, os
HERE = os.path.dirname(os.path.abspath(__file__))
p='docs/UPDATING.md'; s=io.open(p,encoding='utf-8').read()
def rep(a,b,n=1):
    global s
    c=s.count(a); assert c==n,(c,n,a[:120]); s=s.replace(a,b)
assert '@@' not in s
s=s.replace('0.4.675','@@N@@')
def para(start, nxt, new):
    global s
    assert s.count(start)==1, start
    i=s.index(start); j=s.index('>\n'+nxt, i)
    s=s[:i]+new.rstrip('\n')+'\n'+s[j:]
para('> **Antes de actualizar a @@N@@.**', '> **Si una máquina corrió 0.4.670 o 0.4.671:**', io.open(os.path.join(HERE,'before-es.md'),encoding='utf-8').read())
para('> **Before updating to @@N@@.**', '> **If a machine ran 0.4.670 or 0.4.671:**', io.open(os.path.join(HERE,'before-en.md'),encoding='utf-8').read())
# frozen line (ES / EN)
rep('@@N@@ sigue la línea de 0.4.668 (vía 0.4.673 y 0.4.674) y no trae sus cambios', '@@N@@ sigue la línea de 0.4.668 (vía 0.4.673, 0.4.674 y @@P@@) y no trae sus cambios')
rep('@@N@@ continues the 0.4.668 line (through 0.4.673 and 0.4.674) and does not carry their changes', '@@N@@ continues the 0.4.668 line (through 0.4.673, 0.4.674 and @@P@@) and does not carry their changes')
# header (ES / EN)
rep('> **El Escenario B asume que ya estás en 0.4.674.** Si venís de **0.4.673 o de 0.4.668** te estás',
    '> **El Escenario B asume que ya estás en @@P@@.** Si venís de **0.4.674 o de 0.4.673** te estás')
rep('**Las secciones 0.4.674, 0.4.673, 0.4.668 y 0.4.667 no te piden ninguna acción,', '**Las secciones @@P@@, 0.4.674, 0.4.673, 0.4.668 y 0.4.667 no te piden ninguna acción,')
rep('> **Scenario B assumes you are already on 0.4.674.** If you are coming from **0.4.673 or 0.4.668**',
    '> **Scenario B assumes you are already on @@P@@.** If you are coming from **0.4.674 or 0.4.673**')
rep('**The 0.4.674, 0.4.673, 0.4.668 and 0.4.667 sections ask nothing of you,', '**The @@P@@, 0.4.674, 0.4.673, 0.4.668 and 0.4.667 sections ask nothing of you,')
# Scenario B (ES / EN)
rep('## Escenario B — Desde MSPC 0.4.674 en Linux','## Escenario B — Desde MSPC @@P@@ en Linux')
rep('## Scenario B — From MSPC 0.4.674 on Linux','## Scenario B — From MSPC @@P@@ on Linux')
rep('(**0.4.674 → @@N@@**)','(**@@P@@ → @@N@@**)', 2)
rep('2. **Cerrá 0.4.674** con','2. **Cerrá @@P@@** con')
rep('2. **Close 0.4.674** with','2. **Close @@P@@** with')
rep('te devuelve a **0.4.674**','te devuelve a **@@P@@**')
rep('it returns you to **0.4.674**','it returns you to **@@P@@**')
rep('0.4.674 puede no entender estado que @@N@@ ya escribió','@@P@@ puede no entender estado que @@N@@ ya escribió')
rep('0.4.674 may not understand state @@N@@ already wrote','@@P@@ may not understand state @@N@@ already wrote')
# Scenario B2 (ES)
rep('## Escenario B2 — Desde MSPC 0.4.668 o 0.4.673 en Linux','## Escenario B2 — Desde MSPC 0.4.673 o 0.4.674 en Linux')
rep('**0.4.673 → @@N@@** se salta una (la 0.4.674), y\n**0.4.668 → @@N@@** se salta dos',
    '**0.4.674 → @@N@@** se salta una (la @@P@@), y\n**0.4.673 → @@N@@** se salta dos')
rep('- **La sección 0.4.674 la necesitás en los dos casos, y no te pide ninguna acción** (salvo que, al primer',
    '- **La sección @@P@@ la necesitás en los dos casos, y no te pide ninguna acción.** Ahí la ventana entra en\n'
    '  pantallas chicas y se puede achicar, Equipos reintenta solo si el puerto de emparejamiento está\n'
    '  ocupado, la app avisa si falta la CLI de un motor o no inició sesión, y un agente ya no queda trabado\n'
    '  por un aviso escrito en la terminal sin enviar.\n'
    '- **La sección 0.4.674 la necesitás sólo si venís de 0.4.673 o de antes, y no te pide ninguna acción** (salvo que, al primer')
rep('(quince saltos o más)','(dieciséis saltos o más)')
rep('(catorce saltos o más)','(quince saltos o más)')
rep('2. **Cerrá la versión que tenés** (0.4.668 o 0.4.673)','2. **Cerrá la versión que tenés** (0.4.673 o 0.4.674)')
# Scenario B2 (EN)
rep('## Scenario B2 — From MSPC 0.4.668 or 0.4.673 on Linux','## Scenario B2 — From MSPC 0.4.673 or 0.4.674 on Linux')
rep('**0.4.673 → @@N@@** skips one (0.4.674) and\n**0.4.668 → @@N@@** skips two',
    '**0.4.674 → @@N@@** skips one (@@P@@) and\n**0.4.673 → @@N@@** skips two')
rep('- **You need the 0.4.674 section in both cases, and it asks nothing of you** (except that, on the first',
    '- **You need the @@P@@ section in both cases, and it asks nothing of you.** There, the window fits small\n'
    '  screens and can be resized, Teams retries by itself when the pairing port is busy, the app says when\n'
    '  an engine CLI is missing or not signed in, and an agent no longer stays stuck on a nudge typed into\n'
    '  its terminal but never sent.\n'
    '- **You need the 0.4.674 section only if you are coming from 0.4.673 or earlier, and it asks nothing of you** (except that, on the first')
rep('(fifteen jumps or more)','(sixteen jumps or more)')
rep('(fourteen jumps or more)','(fifteen jumps or more)')
rep('2. **Close the version you are on** (0.4.668 or 0.4.673)','2. **Close the version you are on** (0.4.673 or 0.4.674)')
s=s.replace('@@N@@','0.4.676').replace('@@P@@','0.4.675')
assert '@@' not in s
io.open(p,'w',encoding='utf-8').write(s)
print('UPDATING.md rolled to 0.4.676')
