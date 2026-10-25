// t-2062 S9 — god's Done criterion: the migration, tested on a COPY of a real store.
// Never touches the original: it copies first and opens only the copy.
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const REAL = '/home/neindev8/.local/share/astral';
const work = mkdtempSync(join(tmpdir(), 't2062-store-'));
const copy = join(work, 'astral');
cpSync(REAL, copy, { recursive: true });
const schemaBefore = existsSync(join(copy, 'SCHEMA')) ? readFileSync(join(copy, 'SCHEMA'), 'utf8').trim() : '(none)';
console.log('copy of the real store at', copy, '| SCHEMA before =', schemaBefore);
console.log('records before:', readdirSync(join(copy, 'meta')).length);

const { Astral } = await import('/home/neindev8/Escritorio/ASTRAL/dist/index.js');
const astral = Astral.open(copy, {});
console.log('astral.schema before =', astral.schema);
const report = await astral.migrate();
console.log('migrate() report =', JSON.stringify(report));
console.log('astral.schema after  =', astral.schema);
const schemaAfter = readFileSync(join(copy, 'SCHEMA'), 'utf8').trim();
console.log('SCHEMA file after =', schemaAfter);
if (report) {
  console.log('backup exists on disk =', existsSync(report.backup), '->', report.backup);
  console.log('unresolved =', (report.unresolved ?? []).length);
}
// Idempotence: the second call must be a no-op, which is what makes MSPC safe to run it on open.
const again = await astral.migrate();
console.log('second migrate() =', again === undefined ? 'undefined (no-op)' : JSON.stringify(again));
// Still readable afterwards.
const h = await astral.health();
console.log('health after =', JSON.stringify(h));
astral.close();
console.log('ORIGINAL untouched: SCHEMA still =', readFileSync(join(REAL, 'SCHEMA'), 'utf8').trim());
