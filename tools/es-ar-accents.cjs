'use strict';

/**
 * t-932/t-934 — es-AR accent audit and locale-gate candidate source.
 *
 *   node tools/es-ar-accents.cjs            # report
 *   node tools/es-ar-accents.cjs --keys     # just the keys, one per line
 *
 * The CLI remains a manual audit: every candidate needs a person to decide whether the sentence is
 * correct. The t-934 locale gate imports this module and compares candidate paths in both directions
 * against tools/es-ar-accents-baseline.json, whose four reviewed false positives are justified by
 * key. That catches candidate drift without pretending every hit is a defect.
 *
 * WHY THE CLI DOES NOT FAIL ON HITS: two classes of false positive make a generic accent guard cry
 * wolf, and a guard people learn to ignore is worse than none —
 *   1. English proper nouns and UI labels quoted inside Spanish copy ("Complete Version", Notion's
 *      "Internal Integration Secret");
 *   2. legitimate homographs — `miro` (I look) vs `miró` (he looked), `corto` (I cut) vs `cortó`,
 *      `esta` vs `está`. Only a person reading the sentence can tell those apart.
 * So the CLI prints candidates for a human to judge; baseline drift is what fails the locale gate.
 *
 * TWO MEASUREMENT TRAPS, both of which produced a WRONG first number (55 instead of 20):
 *   1. `{{placeholders}}` are VARIABLE NAMES, not Spanish words. Without stripping them, "version"
 *      alone appears 28 times and not one of them is an error.
 *   2. Spanish plurals of -ión nouns LOSE the accent: conexión→conexiones, dirección→direcciones,
 *      acción→acciones, botón→botones, sesión→sesiones, versión→versiones, razón→razones. A word list
 *      that includes them inflates the count AND invites "fixes" that break correct Spanish.
 * The list below therefore holds only words whose accented form is the ONLY correct spelling.
 */

const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'src/renderer/src/i18n/locales/es-AR.json');

/** Always accented in Spanish; no unaccented homograph. Singulars only where the plural drops it. */
const ALWAYS_ACCENTED = [
  'tambien', 'direccion', 'configuracion', 'maquina', 'maquinas', 'ultimo', 'ultima', 'ultimos',
  'ultimas', 'asi', 'aqui', 'informacion', 'conexion', 'sesion', 'version', 'numero', 'numeros',
  'codigo', 'codigos', 'dia', 'dias', 'despues', 'segun', 'accion', 'opcion', 'razon', 'boton',
  'estatico', 'estaticos', 'automatico', 'automatica', 'deberia', 'habia', 'todavia', 'ningun',
  'algun', 'linea', 'lineas', 'rapido', 'minimo', 'maximo', 'publico', 'electronico', 'telefono',
  'reves', 'atras', 'ademas', 'quizas', 'jamas', 'corrio', 'miro'
];

const WORD = new RegExp(`(?<![\\w{])(${ALWAYS_ACCENTED.join('|')})(?![\\w}])`, 'gi');
/** Placeholders are variable names: strip before matching (trap 1). */
const stripPlaceholders = (s) => s.replace(/\{\{[^}]*\}\}/g, ' ');

function flatten(value, prefix = '', out = {}) {
  if (typeof value === 'string') { out[prefix] = value; return out; }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  }
  return out;
}

/** Return the candidate list for one parsed locale tree. No output and no pass/fail policy here. */
function findCandidates(locale) {
  const strings = flatten(locale);
  const hits = [];
  for (const [key, text] of Object.entries(strings)) {
    const words = [...new Set([...stripPlaceholders(text).matchAll(WORD)].map((m) => m[1].toLowerCase()))];
    if (words.length) hits.push({ key, words, text });
  }
  return { strings, hits };
}

/** Read one locale file and expose its candidates to callers such as the locale gate. */
function candidatesForFile(file = FILE) {
  return findCandidates(JSON.parse(fs.readFileSync(file, 'utf8')));
}

function printCli({ strings, hits }, keysOnly) {
  if (keysOnly) {
    for (const h of hits) console.log(h.key);
  } else {
    const accented = Object.values(strings).filter((s) => /[áéíóúñü¿¡]/.test(s)).length;
    console.log(`es-AR strings: ${Object.keys(strings).length} (${accented} already carry an accent)`);
    console.log(`candidates with an unambiguous missing accent: ${hits.length}`);
    console.log('READ EACH ONE. A hit is a candidate, not a defect — see the two false-positive classes above.\n');
    for (const h of hits) console.log(`${h.key}\n    words: ${h.words.join(', ')}\n    "${h.text}"`);
  }
}

if (require.main === module) {
  printCli(candidatesForFile(), process.argv.includes('--keys'));
}

module.exports = { candidatesForFile, findCandidates };
