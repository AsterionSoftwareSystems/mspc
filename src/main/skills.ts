/**
 * SKILLS — what the coding agents on this machine can actually do, plus a
 * browsable catalog of what they could.
 *
 * Two halves, deliberately separate:
 *
 *  1. LOCAL — skills already installed, discovered by walking the directories
 *     each CLI reads. Claude Code is the well-specified one: a skill is a folder
 *     containing SKILL.md whose YAML frontmatter carries `name` and
 *     `description`. OpenCode and Codex use plugin/config directories instead,
 *     so they are reported as plugins rather than pretending they share a format.
 *
 *  2. CATALOG — abubakarsiddik31/claude-skills-collection: 227 skills in 13
 *     categories, as markdown tables with a GitHub source link per row. It has no
 *     JSON index (checked), so entries are parsed from the raw markdown and
 *     cached on disk. Network failure is never fatal: a stale cache, then an
 *     empty list, then the UI says so.
 *
 *  3. CATALOG (curated, ours) — resources/skill-catalog.json: the third-party
 *     skills this app is willing to offer, each pinned to a commit SHA, carrying
 *     its SPDX licence, its origin URL and a sha256 of the exact tree that SHA
 *     produces. Data only: this file offers, it does not install.
 *
 *     Its vendored copies live in resources/skill-vendor/, DELIBERATELY NOT in
 *     resources/skills/ — t-762 B5. Everything under resources/skills/ is copied
 *     into every agent on every spawn by copyBundledSkills() (hive.ts), which is
 *     to say it is ON. The catalog's promise is the opposite: nothing is on until
 *     the user turns it on. Until the per-item switch exists (B3), the only way to
 *     ship these inert is to ship them somewhere that copy never reads.
 *
 * WHAT THIS FILE DOES AND DOES NOT DO — read this before adding to it.
 *
 * It DOES install and uninstall, on the user's explicit request, one item at a
 * time: installSkill() writes a single folder under ~/.claude/skills and
 * uninstallSkill() removes one it can prove is a skill folder. (Until t-762 this
 * header claimed "nothing here installs anything", which stopped being true the
 * day installSkill landed three hundred lines below it. A rule two readers can
 * derive opposite conclusions from is a latent bug — t-677 — so it is written
 * down here once, in the file it governs.)
 *
 * It does NOT install anything on its own. Nothing in the curated catalog is on
 * until the user turns it on, one item at a time: installing a third-party skill
 * means running someone else's instructions inside an agent that has the user's
 * tools, and that decision stays with the user. What this file owes the user in
 * return is the three facts they need to make it — what it is, who wrote it and
 * under what licence — and a pinned SHA, so what arrives is what was reviewed.
 */
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, basename, dirname, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { getText } from './fetchText';
import { isInside, realpathLoose } from './fs';
import { vendoredDirName, type SkillConsent } from '../shared/vendoredSkills';

export interface LocalSkill {
  id: string;
  name: string;
  description: string;
  /** Which CLI reads this directory. */
  provider: 'claude' | 'opencode' | 'codex';
  /** 'user' = global for the whole machine, 'project' = one repo, 'bundled' = ships with the app. */
  scope: 'user' | 'project' | 'bundled';
  path: string;
  /** t-616: scopes of same-(provider,name) entries this one took precedence over
   *  (project > user > bundled). Empty when nothing else shared its name — most
   *  skills. Lets the UI say "this shadows the bundled copy" instead of the
   *  precedence rule silently hiding the other one. */
  shadows: LocalSkill['scope'][];
}

export interface CatalogSkill {
  name: string;
  description: string;
  url: string;
  category: string;
  /** The publisher, taken from the source URL's GitHub owner — anthropics,
   *  stripe, supabase. The names in this list are bare (`docx`, `pdf`), so the
   *  URL is the only place the publisher appears. */
  owner: string;
}

/**
 * One row of OUR curated catalog (resources/skill-catalog.json), as opposed to
 * CatalogSkill above, which is a row scraped from someone else's README.
 *
 * The difference that matters is provenance. A CatalogSkill knows a name and a
 * link; a CatalogEntry knows WHICH COMMIT it means (`sha`), WHAT THAT COMMIT
 * CONTAINS (`sha256`), and UNDER WHAT TERMS (`license`, `licenseUrl`). Those
 * three are why this type exists: a link to a moving branch cannot be reviewed
 * once and trusted later, and a skill whose licence nobody can see is a licence
 * decision taken on the user's behalf without telling them.
 */
export interface CatalogEntry {
  /** `<owner>.<skill-folder>`, stable across re-pins. The id the UI keys on. */
  id: string;
  /** t-762 B5. A 'skill' is a folder this app can install and then VERIFY against `sha256`. An 'app' is a program
   *  (HackGpt is Python + Docker) that this app can pin, name and show terms for, but cannot install — so it carries
   *  no digest, because a digest nobody checks is a promise nobody keeps. The asymmetry is enforced below. */
  kind: 'skill' | 'app';
  title: string;
  oneLiner: string;
  /** `owner/repo` on github.com. */
  repo: string;
  /** Full 40-hex commit SHA. Never a branch: a branch is not a thing you reviewed. */
  sha: string;
  /** Folder inside the repo at `sha`; empty when the repo root IS the skill. */
  path: string;
  /** SPDX id read from the repo's own LICENSE file, not guessed from the API. The API's `spdx_id` is not enough:
   *  it says NOASSERTION for a bespoke proprietary licence and NONE for no licence at all — two answers that look
   *  alike and mean opposite things for redistribution, and only the file tells them apart. */
  license: string;
  /** Absent only when there is no LICENSE to point at (`license: 'NONE'`), which then demands `licenseNote`. */
  licenseUrl?: string;
  /** t-762 B5. Says in the user's own words what a non-standard licence obliges them to, and why an entry with no
   *  licence at all is here. Required whenever `license` is NONE or NOASSERTION: those two are the cases where the
   *  SPDX id alone would mislead. */
  licenseNote?: string;
  /** Where it came from, pinned: .../tree/<sha>[/<path>]. */
  origin: string;
  bytes: number;
  files: number;
  /** sha256 of the tree at (sha, path) — see skillTreeDigest() for the recipe. */
  sha256: string;
  category: string;
  /** 'vendored' ships inside the app, inert; 'on-demand' is fetched when asked. */
  delivery: 'vendored' | 'on-demand';
  /** Present when using the skill against systems is only lawful with permission. */
  advisory?: 'authorized-use-only';
  /** t-762 B6. What an on-demand app costs the user BEFORE they go and get it. Only an app carries this: a
   *  vendored skill's cost is already `bytes`/`files`, measured from the tree we ship. */
  footprint?: OnDemandFootprint;
}

/**
 * t-762 B6: the cost of an on-demand app, stated before the user commits to it.
 *
 * Every figure here arrives WITH the place it came from, and the validator refuses one that does not. The reason is
 * this card's own history: the first draft of the olmocr entry was going to say 16.6 GB, taken from our Phase A
 * report. Upstream's README at the pinned commit says `30GB of free disk space` — the earlier number was the model
 * weights, not the disk the user needs, and a preflight built on it would have told someone with 20 GB free that
 * they had room. A bare number on a "how big is this" screen is exactly the defect this card exists to remove, so
 * the schema does not accept one.
 */
export interface OnDemandFootprint {
  /** Free disk space the upstream project asks for, in bytes.
   *
   *  t-762 B6 R2 (Ryan, LOW): upstream writes "30GB" and does not say which GB, so the conversion is OURS and is
   *  stated here rather than left in a multiplication. We read it as BINARY (30 GiB = 32,212,254,720), for two
   *  reasons: a preflight should err toward demanding MORE free space, not less — a decimal reading would pass a
   *  disk 2.2 GB smaller than the binary one — and the disk itself reports binary, so `humanBytes` renders this as
   *  "30 GB" and the screen agrees with the quote. The `quote` field keeps upstream's exact words, so a reader can
   *  always see that the unit was our call and not theirs. */
  diskBytes: number;
  /** GPU memory required, in bytes, when the project needs a GPU at all. Absent means it does not. */
  gpuBytes?: number;
  /** Requirements no number carries — a GPU vendor, a runtime, a service. Shown next to the sizes. */
  requires?: string[];
  /** Where the figures come from. Must be a permalink containing the entry's own pinned `sha`, so the citation
   *  cannot drift onto a later README that says something else. */
  source: string;
  /** Upstream's own words, quoted. A paraphrase can drift from its source; a quotation is checkable. */
  quote: string;
}

export interface SkillCatalog {
  schemaVersion: number;
  generatedAt: string;
  entries: CatalogEntry[];
}

/**
 * The digest recipe behind CatalogEntry.sha256, written down as code so the
 * number in the catalog is one anybody can recompute instead of one everybody
 * has to trust.
 *
 * sha256 over `<path>\0<sha256 of the file's bytes>\n` for every file, sorted by
 * path. Sorting is what makes it independent of the order a filesystem or an API
 * happens to hand the files back; hashing the path as well as the content is what
 * makes it notice a file that was renamed rather than edited.
 *
 * CANONICALISE FIRST, THEN SORT — t-762 R2, Ryan's M2. The first version sorted the
 * paths as given and converted separators while hashing, so the same tree hashed
 * differently depending on the separator it arrived with: `a\x.md` sorts AFTER
 * `aZ.md` (0x5C > 0x5A) while `a/x.md` sorts BEFORE it (0x2F < 0x5A), and the byte
 * stream fed to the hash changed although the files had not. A digest whose value
 * depends on which machine computed it cannot be the thing a download is checked
 * against, which is this function's only job.
 *
 * The canonical form is the POSIX one, because that is what git and the GitHub API
 * hand back. A backslash is therefore read as a separator, never as a filename
 * character — legal on POSIX, vanishingly unlikely inside a skill folder, and the
 * alternative is a platform-dependent digest, which is worse. Stated rather than
 * left to be discovered.
 *
 * Refuses rather than guesses on the two inputs that would make the stream
 * ambiguous: a path containing the NUL that separates path from hash, and two paths
 * that are different before canonicalisation and identical after it.
 */
export function skillTreeDigest(files: Array<{ path: string; content: Buffer | string }>): string {
  const canon = files.map((f) => {
    const path = f.path.split(/[\\/]+/).join('/').replace(/^\/+|\/+$/g, '');
    if (f.path.includes('\0')) throw new Error(`skillTreeDigest: a path may not contain NUL: ${JSON.stringify(f.path)}`);
    if (!path) throw new Error('skillTreeDigest: a path may not be empty');
    return { path, content: f.content };
  });
  const seen = new Set<string>();
  for (const f of canon) {
    if (seen.has(f.path)) throw new Error(`skillTreeDigest: two paths are the same once canonicalised: ${f.path}`);
    seen.add(f.path);
  }
  const h = createHash('sha256');
  for (const f of canon.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const body = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, 'utf8');
    h.update(f.path);
    h.update('\0');
    h.update(createHash('sha256').update(body).digest('hex'));
    h.update('\n');
  }
  return h.digest('hex');
}

const SHA1_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Validate the curated catalog, reporting EVERY reason it was rejected rather
 * than the first. A catalog is data we ship and later verify downloads against,
 * so a malformed row must be named, not silently dropped: dropping one would
 * make a shorter catalog look like a correct one.
 */
/**
 * t-762 B6 R2 (Ryan): is this source a permalink to THIS repo at THIS commit?
 *
 * R1 asked `source.includes(sha)`, and a substring is not a permalink. It accepted the bare sha, it accepted
 * `https://example.invalid/<sha>`, and — worst — it accepted `…/blob/main/README.md#<sha>`, a BRANCH url wearing
 * the sha as a fragment, which is exactly the thing the rule exists to refuse: it keeps resolving after upstream
 * edits the number, and then our figure and its citation disagree with nobody noticing. The check has to read the
 * url, not scan it.
 *
 * A fragment is allowed and useful (`#L221` points at the line the quote came from); it is the PATH that must pin.
 */
export function pinnedSourceRefusal(repo: string, sha: string, source: string): string | null {
  let u: URL;
  try { u = new URL(source); } catch { return 'must be a URL'; }
  if (u.protocol !== 'https:') return `must be https, got ${JSON.stringify(u.protocol)}`;
  if (u.hostname !== 'github.com') return `must live on github.com, got ${JSON.stringify(u.hostname)}`;
  const parts = u.pathname.replace(/^\/+/, '').split('/');
  const [owner, name, kind, ref, ...file] = parts;
  if (!owner || !name || `${owner}/${name}` !== repo) {
    return `must point at ${repo}, got ${JSON.stringify(`${owner ?? ''}/${name ?? ''}`)}`;
  }
  if (kind !== 'blob') return `must be a /blob/ link to the file the figures come from, got ${JSON.stringify(kind ?? '')}`;
  if (ref !== sha) return `must be pinned to this entry's commit ${sha}, got ${JSON.stringify(ref ?? '')} — a branch keeps resolving after upstream edits the number`;
  if (file.length === 0 || !file.join('/')) return 'must name the file the figures come from, not just the commit';
  return null;
}

export function validateSkillCatalog(doc: unknown): { ok: true; catalog: SkillCatalog } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const d = doc as Partial<SkillCatalog> | null;
  if (!d || typeof d !== 'object') return { ok: false, errors: ['catalog is not an object'] };
  if (d.schemaVersion !== 1) errors.push(`schemaVersion must be 1, got ${JSON.stringify(d.schemaVersion)}`);
  if (typeof d.generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.generatedAt)) errors.push('generatedAt must be a YYYY-MM-DD string');
  if (!Array.isArray(d.entries)) return { ok: false, errors: [...errors, 'entries must be an array'] };

  const seen = new Set<string>();
  d.entries.forEach((e, i) => {
    const at = (m: string) => errors.push(`entries[${i}]${e && (e as CatalogEntry).id ? ` (${(e as CatalogEntry).id})` : ''}: ${m}`);
    if (!e || typeof e !== 'object') { at('is not an object'); return; }
    const x = e as CatalogEntry;
    for (const k of ['id', 'title', 'oneLiner', 'repo', 'sha', 'license', 'origin', 'category'] as const) {
      if (typeof x[k] !== 'string' || !x[k]) at(`${k} must be a non-empty string`);
    }
    if (x.kind !== 'skill' && x.kind !== 'app') at(`kind must be 'skill' or 'app', got ${JSON.stringify(x.kind)}`);
    // t-762 B5: NONE ('no LICENSE file at all') and NOASSERTION ('a licence, but not one anybody recognises') are the
    // two values where the SPDX id on its own would mislead a reader into thinking the terms are ordinary. Neither
    // ships without a note saying, in words, what the user is actually being handed.
    if ((x.license === 'NONE' || x.license === 'NOASSERTION') && (typeof x.licenseNote !== 'string' || !x.licenseNote.trim())) {
      at(`license ${x.license} demands a non-empty licenseNote: the SPDX id alone would read as ordinary terms`);
    }
    if (x.licenseNote !== undefined && (typeof x.licenseNote !== 'string' || !x.licenseNote.trim())) {
      at('licenseNote, when present, must be a non-empty string');
    }
    if (x.license !== 'NONE' && (typeof x.licenseUrl !== 'string' || !x.licenseUrl)) {
      at('licenseUrl is required unless there is no LICENSE to point at (license NONE)');
    }
    if (x.license === 'NONE' && x.licenseUrl !== undefined) {
      at('license NONE means there is no LICENSE file, so there is no licenseUrl to give');
    }
    // An app is pinned and named, never installed: it has no vendored tree, so it must not carry a digest or a size
    // that nothing will ever check. A skill is the opposite — it is only worth shipping if it can be verified.
    if (x.kind === 'app') {
      for (const k of ['sha256', 'bytes', 'files'] as const) {
        if (x[k] !== undefined) at(`an app entry must not carry ${k}: nothing installs it, so nothing would verify it`);
      }
      if (x.delivery !== 'on-demand') at(`an app entry must be delivery 'on-demand', got ${JSON.stringify(x.delivery)}`);
    }
    // t-762 B6: a footprint belongs to an app and nothing else — a vendored skill's cost is `bytes`/`files`,
    // measured from the tree we ship, and a second, hand-written size beside it would be a number nobody checks.
    if (x.footprint !== undefined) {
      if (x.kind !== 'app') at('only an app entry carries a footprint: a vendored skill is measured by bytes/files');
      const f = x.footprint as OnDemandFootprint;
      if (!f || typeof f !== 'object') {
        at('footprint must be an object');
      } else {
        if (!Number.isInteger(f.diskBytes) || f.diskBytes <= 0) at('footprint.diskBytes must be a positive integer');
        if (f.gpuBytes !== undefined && (!Number.isInteger(f.gpuBytes) || f.gpuBytes <= 0)) {
          at('footprint.gpuBytes, when present, must be a positive integer');
        }
        if (f.requires !== undefined && (!Array.isArray(f.requires) || f.requires.some((r) => typeof r !== 'string' || !r.trim()))) {
          at('footprint.requires, when present, must be an array of non-empty strings');
        }
        // The rule this card is really about: no figure without the place it came from, and the place must be
        // pinned. A source that points at a branch would keep resolving after upstream edits the number.
        if (typeof f.source !== 'string' || !f.source) {
          at('footprint.source is required: a size the user cannot check is a number we made up');
        } else {
          const bad = pinnedSourceRefusal(String(x.repo), String(x.sha), f.source);
          if (bad) at(`footprint.source ${bad}`);
        }
        if (typeof f.quote !== 'string' || !f.quote.trim()) {
          at("footprint.quote is required: upstream's own words, so a paraphrase cannot drift from the source");
        }
      }
    }
    if (typeof x.path !== 'string') at('path must be a string (empty means the repo root is the skill)');
    if (seen.has(x.id)) at('duplicate id'); else seen.add(x.id);
    if (!SHA1_RE.test(String(x.sha))) at('sha must be a full 40-hex commit SHA, never a branch name');
    if (x.kind !== 'app') {
      if (!SHA256_RE.test(String(x.sha256))) at('sha256 must be 64 hex chars');
      if (!Number.isInteger(x.bytes) || x.bytes <= 0) at('bytes must be a positive integer');
      if (!Number.isInteger(x.files) || x.files <= 0) at('files must be a positive integer');
    }
    if (x.delivery !== 'vendored' && x.delivery !== 'on-demand') at(`delivery must be 'vendored' or 'on-demand'`);
    if (x.advisory !== undefined && x.advisory !== 'authorized-use-only') at('advisory, when present, must be authorized-use-only');
    // t-762 R2, Ryan's M1: the first version built `want` out of the same `repo` and `sha` it was checking, so a
    // malformed repo made BOTH sides malformed and they matched. `repo = 'owner/repo/tree/main'` with a real 40-hex
    // sha and a consistently rebuilt origin validated green, while the REAL parser read ref='main' off that URL — the
    // validator certified a pin the consumer would have ignored. A check that only replays the construction that
    // allows the error is not a check, so the shape is constrained first and the agreement is then asked of the
    // parser the installer actually uses.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(x.repo))) {
      at(`repo must be exactly owner/repo, got ${JSON.stringify(x.repo)}`);
    }
    if (typeof x.path === 'string' && x.path !== '') {
      const bad = x.path.startsWith('/') || x.path.endsWith('/')
        || x.path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
        || /[\\?#\s]/.test(x.path);
      if (bad) at(`path must be a clean relative folder inside the repo, got ${JSON.stringify(x.path)}`);
    }
    // The consumer is asked FIRST, so this is the check that speaks when origin disagrees with the pin, and the exact
    // string comparison below is left to catch only what the parser forgives.
    const parsed = parseGitHubSourceUrl(String(x.origin));
    if (!parsed) {
      at('origin is not a URL the installer can read — parseGitHubSourceUrl rejects it');
    } else {
      if (`${parsed.owner}/${parsed.repo}` !== x.repo) at(`the installer reads ${parsed.owner}/${parsed.repo} from origin, not ${x.repo}`);
      if (parsed.ref !== x.sha) at(`the installer would fetch ref ${JSON.stringify(parsed.ref)}, not the pinned sha — the pin is decorative`);
      if (parsed.path !== (x.path || '')) at(`the installer reads path ${JSON.stringify(parsed.path)} from origin, not ${JSON.stringify(x.path)}`);
    }
    // parseGitHubSourceUrl strips a fragment, a query and trailing slashes before reading, so it would agree with the
    // pin on a URL carrying decorations we should not be shipping. That is all this exact comparison is still for.
    const want = `https://github.com/${x.repo}/tree/${x.sha}` + (x.path ? `/${x.path}` : '');
    if (x.origin !== want) at(`origin must be exactly the pinned tree URL ${want}, got ${x.origin}`);
    if (x.licenseUrl !== undefined && x.licenseUrl !== `https://github.com/${x.repo}/blob/${x.sha}/LICENSE`) {
      at('licenseUrl must point at the LICENSE at that same pinned sha');
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, catalog: d as SkillCatalog };
}

/** Strip a leading YAML frontmatter block and pull the two fields we render.
 *  Deliberately not a YAML parser: `name` and `description` are all the UI shows,
 *  and description is routinely a multi-line `|` block, which a naive
 *  key:value split would truncate at the first line. */
export function parseSkillFrontmatter(md: string): { name?: string; description?: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const body = m[1];
  const out: { name?: string; description?: string } = {};
  const nameM = /^name:\s*(.+)$/m.exec(body);
  if (nameM) out.name = nameM[1].trim().replace(/^["']|["']$/g, '');
  // Block scalar (`description: |`) → take the indented lines that follow.
  // Consecutive INDENTED lines after `description: |`. The earlier lookahead
  // form ended at `\r?\n?$`, which under /m matches the end of the FIRST line —
  // so every multi-line description silently arrived truncated to one line.
  const blockM = /^description:\s*[|>]-?[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))+)/m.exec(body);
  if (blockM) {
    out.description = blockM[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ').trim();
  } else {
    const inlineM = /^description:\s*(.+)$/m.exec(body);
    if (inlineM) out.description = inlineM[1].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

/** Every folder under `dir` holding a SKILL.md, read into a LocalSkill. */
function scanSkillDir(
  dir: string,
  provider: LocalSkill['provider'],
  scope: LocalSkill['scope']
): LocalSkill[] {
  const out: LocalSkill[] = [];
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return out;
    for (const entry of readdirSync(dir)) {
      const skillDir = join(dir, entry);
      const md = join(skillDir, 'SKILL.md');
      try {
        if (!statSync(skillDir).isDirectory() || !existsSync(md)) continue;
        const fm = parseSkillFrontmatter(readFileSync(md, 'utf8'));
        out.push({
          id: `${scope}:${entry}`,
          name: fm.name || entry,
          description: fm.description || '',
          provider,
          scope,
          path: skillDir,
          shadows: []
        });
      } catch { /* one unreadable skill must not hide the rest */ }
    }
  } catch { /* unreadable root → report nothing rather than throw into IPC */ }
  return out;
}

/** Plugin directories for the CLIs that do not use Claude's SKILL.md format.
 *  Reported as entries so the tab tells the truth about what a provider has,
 *  instead of implying only Claude Code is extensible. */
function scanPluginDir(dir: string, provider: LocalSkill['provider'], scope: LocalSkill['scope']): LocalSkill[] {
  const out: LocalSkill[] = [];
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return out;
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith('.')) continue;
      out.push({
        id: `${scope}:${provider}:${entry}`,
        name: entry.replace(/\.(m|c)?js$/i, ''),
        description: `Plugin in ${basename(dirname(dir))}/${basename(dir)}`,
        provider,
        scope,
        path: join(dir, entry),
        shadows: []
      });
    }
  } catch { /* noop */ }
  return out;
}

/**
 * `<configDir>/skills`, and `~/.claude/skills` when no config dir is given.
 *
 * t-837, the same class as t-833/t-835: a Claude config dir is a ROOT, and skills live inside it like
 * everything else. Measured on this machine rather than reasoned: `~/.claude-alt/skills` exists,
 * created by the CLI beside that profile's own `projects/`, `sessions/`, `settings.json` and
 * `plugins/`. So an agent spawned with `CLAUDE_CONFIG_DIR` pointing there reads its skills from there,
 * and the hardcoded home below meant this app looked in, wrote to, and guarded a directory that agent
 * never consults. The question was never "per machine or per profile" — it is "where does the tool
 * look", and the tool answered before we asked.
 */
function skillsRoot(configDir?: string): string {
  const dir = typeof configDir === 'string' && configDir.trim() ? configDir.trim() : join(homedir(), '.claude');
  return join(dir, 'skills');
}

/** Every known profile's skills root, deduped; today's single home root when none is given. */
function skillsRoots(configDirs?: readonly string[]): string[] {
  const list = (configDirs ?? []).filter((d) => typeof d === 'string' && d.trim()).map((d) => skillsRoot(d));
  return list.length ? [...new Set(list)] : [skillsRoot(undefined)];
}

/**
 * Everything installed, deduped by (provider, name) with the most specific scope
 * winning — a project skill shadows the user's, which shadows the bundled copy,
 * which is the same precedence the CLIs themselves apply. t-616: the winning
 * entry carries `shadows`, the scopes of any same-named entries it beat, so the
 * UI can say so instead of the precedence rule silently hiding them.
 */
export function listLocalSkills(
  opts: { cwds: string[]; bundledDir: string | null; configDirs?: readonly string[] }
): LocalSkill[] {
  const home = homedir();
  const found: LocalSkill[] = [
    ...(opts.bundledDir ? scanSkillDir(opts.bundledDir, 'claude', 'bundled') : []),
    ...skillsRoots(opts.configDirs).flatMap((r) => scanSkillDir(r, 'claude', 'user')),
    ...scanPluginDir(join(home, '.config', 'opencode', 'plugin'), 'opencode', 'user'),
    ...scanPluginDir(join(home, '.codex', 'plugins'), 'codex', 'user')
  ];
  for (const cwd of opts.cwds) {
    if (!cwd) continue;
    found.push(...scanSkillDir(join(cwd, '.claude', 'skills'), 'claude', 'project'));
    found.push(...scanPluginDir(join(cwd, '.opencode', 'plugin'), 'opencode', 'project'));
  }
  const rank = { project: 3, user: 2, bundled: 1 } as const;
  const byKey = new Map<string, LocalSkill[]>();
  for (const s of found) {
    const key = `${s.provider}:${s.name.toLowerCase()}`;
    const entries = byKey.get(key);
    if (entries) entries.push(s); else byKey.set(key, [s]);
  }
  const out: LocalSkill[] = [];
  for (const entries of byKey.values()) {
    // EQUAL SCOPE IS NOT PRECEDENCE. The rule is project > user > bundled, and it decides which copy
    // an agent loads when one agent can see both. Two entries at the SAME scope are not in that
    // relation at all — two registered repos each with `.claude/skills/x`, or (since t-837) two
    // accounts each with one — so collapsing them hid one and reported `shadows: ['project']`, a
    // sentence that says a thing shadowed itself. Both survive now; `shadows` keeps its real meaning,
    // the scopes this entry genuinely beat, and the UI can still tell them apart by their path.
    const top = Math.max(...entries.map((s) => rank[s.scope]));
    const shadows = [...new Set(entries.filter((s) => rank[s.scope] < top).map((s) => s.scope))];
    for (const w of entries) {
      if (rank[w.scope] < top) continue;
      out.push(shadows.length ? { ...w, shadows } : w);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** t-535: each cwd's OWN effective skill set: the bundled copy, the user's, and
 *  that cwd's project skills, deduped exactly like listLocalSkills, but WITHOUT
 *  the registered repos skills:local folds into every call (which would credit
 *  every agent with every registered repo's project skills). Names, descriptions
 *  and paths only, the same fields skills:local returns; never file contents. */
export function skillsPerCwd(cwds: string[], bundledDir: string | null): Array<{ cwd: string; skills: LocalSkill[] }> {
  return [...new Set(cwds)].map((cwd) => ({ cwd, skills: listLocalSkills({ cwds: [cwd], bundledDir }) }));
}

const CATALOG_URL =
  'https://raw.githubusercontent.com/abubakarsiddik31/claude-skills-collection/main/README.md';
/** A curated list changes on a human timescale; a day-old copy is fine and keeps
 *  the tab instant on every open after the first. */
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Parse the catalog README into entries.
 *
 * The list is markdown TABLES under `## <emoji> Category` headings:
 *
 *   | Name | Description | Link |
 *   |------|-------------|------|
 *   | **docx** | Create and edit Word documents | [Source](https://github.com/…/tree/main/skills/docx) |
 *
 * Rows that are not skill rows — the header row, the `|---|` rule, the overview
 * table that counts skills per category — are skipped by requiring three cells
 * AND a resolvable https link. Anything else is dropped rather than guessed at:
 * a catalog missing a row is honest, one full of parsed headers is not.
 */
export function parseCatalogMarkdown(md: string): CatalogSkill[] {
  const out: CatalogSkill[] = [];
  let category = 'Skills';
  const seen = new Set<string>();
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const h = /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (h) {
      category = h[1]
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`]/g, '')
        // Leading pictographs only — a blanket non-alphanumeric strip would eat
        // the dot off a name like ".NET".
        .replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '')
        .trim() || category;
      continue;
    }
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 3) continue;
    if (/^-{3,}$/.test(cells[0].replace(/:/g, ''))) continue; // the |---| rule
    const name = cells[0].replace(/[*`]/g, '').trim();
    const description = cells[1].replace(/[*`]/g, '').trim();
    const linkM = /\((https?:\/\/[^)]+)\)/.exec(cells[2]) || /(https?:\/\/\S+)/.exec(cells[2]);
    if (!name || !linkM) continue;
    const url = linkM[1].trim();
    const key = `${name}|${url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ghOwner = /^https:\/\/github\.com\/([^/]+)/i.exec(url);
    out.push({
      name,
      description,
      url,
      category,
      owner: ghOwner ? ghOwner[1].toLowerCase() : 'other'
    });
  }
  return out;
}


/**
 * The catalog, from cache when fresh and from the network otherwise. A failed
 * refresh falls back to whatever is cached — an offline user still gets to
 * browse, flagged as stale, instead of an empty tab and no explanation.
 */
export async function loadCatalog(
  cachePath: string,
  opts: { force?: boolean } = {}
): Promise<{ skills: CatalogSkill[]; fetchedAt: number; stale: boolean; error?: string }> {
  let cached: { skills: CatalogSkill[]; fetchedAt: number } | null = null;
  try {
    if (existsSync(cachePath)) cached = JSON.parse(readFileSync(cachePath, 'utf8'));
  } catch { cached = null; }

  const fresh = cached && Date.now() - cached.fetchedAt < CATALOG_TTL_MS;
  if (fresh && !opts.force) return { skills: cached!.skills, fetchedAt: cached!.fetchedAt, stale: false };

  try {
    const md = await getText(CATALOG_URL);
    const skills = parseCatalogMarkdown(md);
    // An empty parse means the README's shape changed under us. Keep the cache.
    if (skills.length === 0 && cached) {
      return { skills: cached.skills, fetchedAt: cached.fetchedAt, stale: true, error: 'catalog format changed' };
    }
    const payload = { skills, fetchedAt: Date.now() };
    try {
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, JSON.stringify(payload));
    } catch { /* cache is an optimisation, not a requirement */ }
    return { ...payload, stale: false };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (cached) return { skills: cached.skills, fetchedAt: cached.fetchedAt, stale: true, error };
    return { skills: [], fetchedAt: 0, stale: true, error };
  }
}

/* ── Install / uninstall ──────────────────────────────────────────────────────
 *
 * A skill is INSTRUCTIONS THAT RUN INSIDE AN AGENT holding the user's tools and
 * keys, so this half of the file is written as if the source is hostile, because
 * from the app's point of view it is: it is arbitrary content from a public list
 * that anyone can PR into.
 *
 * Every limit below exists to bound a specific abuse:
 *   - the destination name is sanitised, so `../../.claude/settings.json` cannot
 *     be a "skill name";
 *   - each downloaded path is re-checked to be inside the destination AFTER
 *     resolution, so a crafted API response cannot escape it;
 *   - file count, total bytes and depth are capped, so a repo cannot fill a disk;
 *   - only regular files are written — a `symlink` or `submodule` entry from the
 *     contents API is skipped, never followed.
 *
 * Uninstall is the more dangerous verb and is treated as such: it deletes a
 * directory, so it refuses anything that is not INSIDE a known skills root and
 * does not itself contain a SKILL.md. A bundled skill can never be removed — it
 * ships inside the app and would reappear on the next spawn anyway.
 */

/** GitHub's per-directory listing. Only the fields we actually consume. */
interface GhEntry { name: string; path: string; type: string; size?: number; download_url?: string | null }

const MAX_FILES = 60;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 5;

/**
 * A GitHub source URL → the pieces the contents API needs.
 *
 * Two shapes, because the catalog uses both: a folder inside a repo
 * (`owner/repo/tree/<ref>/<path>`, 145 entries) and a whole repo whose root IS
 * the skill (`owner/repo`, 81 entries). For the latter `ref` is empty and the
 * caller omits it, which makes the API use the repo's default branch — there is
 * no reliable way to guess between `main` and `master` and no need to.
 */
export function parseGitHubSourceUrl(url: string): { owner: string; repo: string; ref: string; path: string } | null {
  const clean = url.trim().replace(/[#?].*$/, '').replace(/\/+$/, '');
  const tree = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/?(.*)$/.exec(clean);
  if (tree) {
    const [, owner, repo, ref, path] = tree;
    if (!owner || !repo || !ref) return null;
    return { owner, repo, ref, path: path.replace(/\/+$/, '') };
  }
  const root = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(clean);
  if (root) {
    const [, owner, repo] = root;
    // Reserved paths that are not repositories.
    if (['orgs', 'topics', 'collections', 'sponsors', 'features'].includes(owner.toLowerCase())) return null;
    return { owner, repo: repo.replace(/\.git$/i, ''), ref: '', path: '' };
  }
  return null;
}

/** A folder name we are willing to create. Anything with a separator, a dot-dot,
 *  or a leading dot is rejected outright rather than massaged into safety. */
export function safeSkillDirName(raw: string): string | null {
  const base = raw.trim().split('/').pop() ?? '';
  if (!base || base === '.' || base === '..') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(base)) return null;
  if (base.includes('..')) return null;
  return base;
}

function getJson<T>(url: string): Promise<T> {
  return getText(url).then((t) => JSON.parse(t) as T);
}

/** officialskills.sh pages are a rendering of a GitHub folder and link back to
 *  it. Resolving that link is one request and turns 578 otherwise un-installable
 *  catalog rows into installable ones. */
async function resolveSourceUrl(url: string, io: InstallIO): Promise<string | null> {
  if (parseGitHubSourceUrl(url)) return url;
  if (!/^https:\/\/(www\.)?officialskills\.sh\//i.test(url)) return null;
  try {
    const html = await io.getText(url);
    const m = /https:\/\/github\.com\/[^/"'\s]+\/[^/"'\s]+\/tree\/[^"'\s<>)]+/.exec(html);
    return m ? m[0].replace(/[.,)]+$/, '') : null;
  } catch { return null; }
}

/**
 * What a curated catalog entry promises about the download: the commit it was
 * reviewed at, and the digest of the tree that commit produces (skillTreeDigest).
 * Both or neither — a pin missing half of itself is refused rather than honoured
 * in part, because "pinned" and "checked" are the two halves of the same claim.
 */
export interface InstallPin {
  /** The 40-hex commit SHA. The source URL must fetch THAT, not a branch. */
  sha: string;
  /** The expected skillTreeDigest of everything downloaded. */
  sha256: string;
}

/**
 * t-762 B2 R2, Ryan's M1: the one path shape this installer writes.
 *
 * skillTreeDigest canonicalises separators (B1's cross-platform contract) while the writer resolves
 * the RAW path, and on POSIX a backslash is an ordinary filename character. So `references\notes.md`
 * hashed as `references/notes.md`, matched a pinned digest, and installed a single file whose NAME
 * contains a backslash — a verified install of a layout nobody reviewed, with the reviewed path
 * missing. Rather than canonicalise twice and hope the two agree, the boundary refuses anything that
 * is not already canonical: what is hashed and what is written are then the same string.
 */
export function nonCanonicalPathRefusal(rel: string): string | null {
  if (!rel) return 'the source lists a file with no path';
  if (rel.includes('\\')) return `the source lists ${JSON.stringify(rel)}, whose separators this installer will not interpret`;
  if (rel !== rel.split('/').filter((seg) => seg !== '').join('/')) return `the source lists ${JSON.stringify(rel)}, which is not a canonical path`;
  if (rel.split('/').some((seg) => seg === '.' || seg === '..')) return `the source lists ${JSON.stringify(rel)}, which walks the tree`;
  return null;
}

/** The network, injected so the refusals below can be tested without one. */
export interface InstallIO {
  getJson<T>(url: string): Promise<T>;
  /** `maxBytes` is the budget LEFT for this file: the fetch stops reading when it is passed. */
  getText(url: string, opts?: { maxBytes?: number }): Promise<string>;
}
const realInstallIO: InstallIO = { getJson, getText };

/**
 * Why this pin cannot be honoured, or null when it can.
 *
 * A pin is a promise about WHAT arrives. It is worth nothing if the URL fetches a
 * moving ref, so the ref the installer will actually send to the API must be the
 * pinned commit itself — not a branch that points at it today, which is the same
 * pin-is-decorative failure the catalog validator refuses at the other end.
 */
export function pinRefusal(ref: string, pin: InstallPin | undefined): string | null {
  if (!pin) return null;
  if (!SHA1_RE.test(pin.sha)) return 'the pin is not a full 40-hex commit sha';
  if (!SHA256_RE.test(pin.sha256)) return 'the pin carries no usable sha256 of the tree';
  if (ref !== pin.sha) {
    return `refusing to install: the source fetches ${ref ? JSON.stringify(ref) : 'the default branch'}, not the pinned commit ${pin.sha}`;
  }
  return null;
}

/**
 * Download one skill folder into the user's Claude skills directory.
 *
 * Returns a structured refusal rather than throwing, so the UI can say WHY —
 * "not installable" and "install failed" are different answers for the user.
 *
 * t-762 B2: with a `pin`, the whole tree is downloaded into memory, hashed and
 * compared with the catalog's digest BEFORE a single byte reaches the disk. The
 * hardening around it (t-525/t-538) answers "where may I write"; this answers
 * "is this what was reviewed", and the order matters: a tree that fails the
 * digest is never written, so there is no window in which an agent could load it
 * and nothing to clean up afterwards.
 */
export async function installSkill(
  entryUrl: string,
  entryName: string,
  pin?: InstallPin,
  io: InstallIO = realInstallIO,
  configDir?: string
): Promise<{ ok: true; path: string } | { ok: false; error: string; unsupported?: boolean }> {
  const source = await resolveSourceUrl(entryUrl, io);
  if (!source) {
    return { ok: false, unsupported: true, error: 'No downloadable source — open Learn more to install it by hand.' };
  }
  const gh = parseGitHubSourceUrl(source);
  if (!gh) return { ok: false, unsupported: true, error: 'Source is not a GitHub folder.' };
  // Asked before anything is fetched: an unpinned fetch cannot be made pinned afterwards.
  const badPin = pinRefusal(gh.ref, pin);
  if (badPin) return { ok: false, error: badPin };

  const dirName = safeSkillDirName(gh.path || entryName);
  if (!dirName) return { ok: false, error: 'That skill has a name this app will not create a folder for.' };

  const root = skillsRoot(configDir);
  const dest = join(root, dirName);
  if (existsSync(dest)) return { ok: false, error: `Already installed at ${dest}` };

  // An empty ref means "the repo's default branch" — omit the parameter entirely
  // rather than guessing main vs master.
  const api = (p: string) =>
    `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${p ? encodeURI(p) : ''}`
    + (gh.ref ? `?ref=${encodeURIComponent(gh.ref)}` : '');

  const files: { path: string; url: string; size: number }[] = [];
  let total = 0;
  const walk = async (path: string, depth: number): Promise<string | null> => {
    if (depth > MAX_DEPTH) return 'the folder nests deeper than this installer will follow';
    let listing: GhEntry[];
    try {
      const res = await io.getJson<GhEntry[] | GhEntry>(api(path));
      listing = Array.isArray(res) ? res : [res];
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    for (const it of listing) {
      if (files.length >= MAX_FILES) return 'that skill has more files than this installer will fetch';
      if (it.type === 'dir') {
        const err = await walk(it.path, depth + 1);
        if (err) return err;
        continue;
      }
      // Only regular files. A symlink/submodule entry is skipped, never followed.
      if (it.type !== 'file' || !it.download_url) continue;
      const size = it.size ?? 0;
      total += size;
      if (total > MAX_TOTAL_BYTES) return 'that skill is larger than this installer will fetch';
      const rel = gh.path ? it.path.slice(gh.path.length).replace(/^\/+/, '') : it.path;
      // t-762 B2 R2 (Ryan M1): refused HERE, at the boundary, so the digest and the disk agree by
      // construction instead of by two normalisations that can drift apart.
      const badPath = nonCanonicalPathRefusal(rel);
      if (badPath) return badPath;
      if (files.some((f) => f.path === rel)) return `the source lists ${JSON.stringify(rel)} twice`;
      files.push({ path: rel, url: it.download_url, size });
    }
    return null;
  };

  const walkErr = await walk(gh.path, 0);
  if (walkErr) return { ok: false, error: walkErr };
  if (files.length === 0) return { ok: false, error: 'No files found at that source.' };

  // t-762 B2: fetch the whole tree into memory first, then check it. Nothing is created on disk until the
  // digest agrees, so a tampered or drifted tree is refused with nothing to undo.
  //
  // t-762 B2 R2 (Ryan M2): the walk above bounds what the LISTING CLAIMS, which is the listing's own
  // number — a source that advertises `size: 1` and sends two megabytes passed that check and was then
  // held in memory and written in full. The bytes that actually arrive are measured here and the running
  // total is what enforces MAX_TOTAL_BYTES, so the cheap pre-check stays a pre-check and the real
  // measurement is the bound.
  const bodies: Array<{ path: string; content: string }> = [];
  let received = 0;
  try {
    for (const f of files) {
      // The remaining budget goes DOWN to the fetch, so an oversized body is cut off as it arrives
      // instead of being buffered whole and refused afterwards (Ryan's M2, second half). The running
      // total below still adds the files up: the cap bounds one file, the total bounds the tree.
      const content = await io.getText(f.url, { maxBytes: MAX_TOTAL_BYTES - received });
      received += Buffer.byteLength(content, 'utf8');
      if (received > MAX_TOTAL_BYTES) {
        return { ok: false, error: 'that skill sent more bytes than this installer will hold, whatever its listing claimed' };
      }
      bodies.push({ path: f.path, content });
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (pin) {
    let got: string;
    try {
      got = skillTreeDigest(bodies);
    } catch (e) {
      // A tree the digest recipe refuses to hash (a NUL in a path, two paths that collide once canonicalised)
      // cannot be compared with the catalog's number, and an unverifiable tree is not an installable one.
      return { ok: false, error: `refusing to install: the download cannot be hashed (${e instanceof Error ? e.message : String(e)})` };
    }
    if (got !== pin.sha256) {
      return {
        ok: false,
        error: `refusing to install: the download does not match the catalog. Expected sha256 ${pin.sha256}, got ${got}. Nothing was written.`
      };
    }
  }

  // Write only after the whole tree resolved, so a mid-download failure cannot
  // leave a half-installed skill that an agent would then load.
  // t-538: dest is created HERE and exclusively, so the loop writes into a folder this call made. existsSync above
  // answers false for a dangling link, and the listing walk leaves seconds for something to appear at dest.
  try {
    mkdirSync(root, { recursive: true });
    mkdirSync(dest);
  } catch {
    return { ok: false, error: `refusing to install over an existing entry at ${dest}` };
  }
  const realDest = realpathLoose(dest);
  // t-762 B2, found by re-aiming t-538's own plant: between mkdirSync(dest) above and this line, dest
  // itself can be swapped for a link pointing anywhere, and every containment check below is made
  // against the link's TARGET — so they all pass and the files land outside. Resolving the root too and
  // demanding that dest still resolves inside it closes that window: a legitimate dest resolves under
  // the skills root even when ~/.claude is itself a symlink, and a swapped one does not.
  if (!isInside(realpathLoose(root), realDest)) {
    return { ok: false, error: `refusing to write outside the skill folder: ${dest} no longer resolves inside ${root}` };
  }
  const written: string[] = [];
  try {
    for (const [i, f] of files.entries()) {
      const target = resolve(dest, f.path);
      // Post-resolution containment: the only check that survives a crafted path.
      if (target !== dest && !target.startsWith(dest + sep)) {
        throw new Error(`refusing to write outside the skill folder: ${f.path}`);
      }
      const body = bodies[i].content;
      // t-538: re-checked after the download, right before touching the disk: every ancestor, resolved through its
      // symlinks (t-525 F4's helpers), must still be inside the folder this call created, so a link planted in dest
      // meanwhile is not followed. The file is created exclusively ('wx'), so a planted last component is not either.
      const realEntry = join(realpathLoose(dirname(target)), basename(target));
      if (realEntry === realDest || !isInside(realDest, realEntry)) {
        throw new Error(`refusing to write outside the skill folder: ${f.path}`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body, { flag: 'wx' });
      written.push(target);
    }
  } catch (e) {
    // t-538: only while dest is still the real folder this call created, never a link put in its place; rm unlinks
    // any link found inside it without following it, so nothing outside dest is touched.
    try {
      if (lstatSync(dest).isDirectory() && realpathLoose(dest) === realDest) rmSync(dest, { recursive: true, force: true });
    } catch { /* best effort */ }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true, path: dest };
}

/**
 * Read and validate the curated catalog that ships with the app.
 *
 * A catalog that does not parse or does not validate is an EMPTY catalog, never a
 * partial one: the digests in this file are what downloads are checked against, so
 * offering the rows that happened to survive a malformed file would be offering
 * unreviewed rows with a reviewed file's authority.
 */
export function readCuratedCatalog(file: string): { ok: true; catalog: SkillCatalog } | { ok: false; errors: string[] } {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, errors: [`cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`] };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    return { ok: false, errors: [`${file} is not JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  return validateSkillCatalog(doc);
}

/**
 * Install one CURATED entry, by id, always pinned and always verified.
 *
 * This is the only way the curated catalog is installed from: the entry's own sha
 * and sha256 become the pin, so there is no call shape in which a curated row is
 * fetched from a branch or written without being checked. installSkill's `pin` is
 * optional because the old scraped catalog (2) has no digests to offer; it is not
 * optional here.
 */
/**
 * t-762 B6: does this machine have room, and what do we say when it does not.
 *
 * Pure on purpose: the decision is arithmetic over two numbers, and the only part that can fail (asking the OS how
 * much is free) is the caller's. That keeps the interesting case — "not enough" — testable without a full disk.
 *
 * `free` is what the filesystem reports available to this user. A `null` free means the question could not be
 * answered, which is NOT the same as "no room": we say so instead of guessing, because a preflight that invents a
 * pass is worse than no preflight at all.
 */
export function diskPreflight(
  need: number,
  free: number | null
): { state: 'ok'; free: number } | { state: 'short'; free: number; shortfall: number } | { state: 'unknown' } {
  if (free === null || !Number.isFinite(free) || free < 0) return { state: 'unknown' };
  return free >= need ? { state: 'ok', free } : { state: 'short', free, shortfall: need - free };
}

/** Bytes as a person reads them: "30 GB", "1.5 GB", "512 MB". Binary units (GiB) are what the disk reports and what
 *  upstream READMEs mean by "GB", so the two agree rather than differing by 7% at this size. */
export function humanBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  const s = v >= 100 || i === 0 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, '');
  return `${s} ${u[i]}`;
}

/** t-762 B6: one on-demand app as the UI needs it — what it costs, where that figure comes from, and whether
 *  this machine has the room. Pure, so the interesting states (short, unknown) are testable without a full disk. */
export interface OnDemandAppView {
  id: string;
  title: string;
  oneLiner: string;
  license: string;
  licenseNote?: string;
  origin: string;
  footprint?: OnDemandFootprint;
  /** null when the entry declares no footprint: there is no figure, so there is nothing to check it against. */
  disk: { state: 'ok'; free: number } | { state: 'short'; free: number; shortfall: number } | { state: 'unknown' } | null;
}

/**
 * The rows the Settings list draws for apps this product pins but never installs.
 *
 * `free` is what the caller measured, or null when it could not be measured. It is passed in rather than read
 * here so that "not enough room" and "could not tell" are both reachable in a test — the two answers a disclosure
 * screen must never blur, because only one of them means the user can proceed.
 */
export function onDemandAppViews(catalog: SkillCatalog, free: number | null): OnDemandAppView[] {
  return catalog.entries
    .filter((e) => e.kind === 'app')
    .map((e) => ({
      id: e.id,
      title: e.title,
      oneLiner: e.oneLiner,
      license: e.license,
      licenseNote: e.licenseNote,
      origin: e.origin,
      footprint: e.footprint,
      disk: e.footprint ? diskPreflight(e.footprint.diskBytes, free) : null
    }));
}

/** t-769: one curated third-party SKILL as the list needs it — what it is, whose terms it carries, and whether
 *  this user has turned it on. `enabled` is the consent B3 already enforces, not a wish: the same id, read from
 *  the same config the spawn path reads. */
export interface CuratedSkillView {
  id: string;
  title: string;
  oneLiner: string;
  license: string;
  licenseUrl?: string;
  /** Present when the terms oblige the user to something a badge cannot say on its own. */
  licenseNote?: string;
  origin: string;
  category: string;
  /** Present when using the skill against systems is only lawful with permission. */
  advisory?: 'authorized-use-only';
  bytes: number;
  files: number;
  /** Off until the user says otherwise — the same default the spawn path applies when this id is absent. */
  enabled: boolean;
}

/**
 * The rows the curated list draws, and the switch position for each.
 *
 * VENDORED ONLY, AND ONLY WITH A USABLE FOLDER NAME, because those are exactly the entries consent can act on.
 * vendoredSkillIndex() skips any entry whose id is not a name this app would create a folder for, and
 * syncVendoredSkills() therefore never copies it — so drawing a switch for such a row would offer the user a
 * control that silently does nothing, which is worse than not offering it. Today all 47 vendored ids are usable,
 * so this filter changes no row; it is here so that adding an entry with a hostile id cannot put a dead switch on
 * the screen.
 *
 * `consent` is passed in rather than read here so the off/on rows are both reachable in a test without a config.
 */
export function curatedSkillViews(catalog: SkillCatalog, consent: SkillConsent): CuratedSkillView[] {
  return catalog.entries
    .filter((e) => e.kind === 'skill' && e.delivery === 'vendored' && vendoredDirName(e) !== null)
    .map((e) => ({
      id: e.id,
      title: e.title,
      oneLiner: e.oneLiner,
      license: e.license,
      licenseUrl: e.licenseUrl,
      licenseNote: e.licenseNote,
      origin: e.origin,
      category: e.category,
      advisory: e.advisory,
      bytes: e.bytes,
      files: e.files,
      enabled: consent?.[e.id]?.enabled === true
    }));
}

export async function installCuratedSkill(
  id: string,
  catalogFile: string,
  io?: InstallIO
): Promise<{ ok: true; path: string } | { ok: false; error: string; unsupported?: boolean }> {
  const read = readCuratedCatalog(catalogFile);
  if (!read.ok) return { ok: false, error: `the catalog was refused: ${read.errors.join('; ')}` };
  const entry = read.catalog.entries.find((e) => e.id === id);
  if (!entry) return { ok: false, error: `no catalog entry with id ${JSON.stringify(id)}` };
  // t-762 B6: this already failed closed — an app carries no sha256, so pinRefusal stopped it before a byte moved.
  // But it answered "the pin carries no usable sha256 of the tree", which names the wrong cause and sends the
  // reader to look for a missing digest instead of at what this row IS. With a second app in the catalog the path
  // is one a user reaches, so the refusal says what is true: an app is not a thing this installer installs.
  if (entry.kind === 'app') {
    return {
      ok: false,
      unsupported: true,
      error: `${entry.title} is an application, not an installable skill — this app pins and describes it, but you install it yourself.`
    };
  }
  return installSkill(entry.origin, entry.title, { sha: entry.sha, sha256: entry.sha256 }, io ?? realInstallIO);
}

/**
 * Remove an installed skill. Refuses anything it cannot prove is a skill folder
 * inside a skills root — the failure mode of getting this wrong is deleting a
 * directory of the user's work.
 */
export function uninstallSkill(
  skillPath: string,
  opts: { cwds: string[]; configDirs?: readonly string[] }
): { ok: true } | { ok: false; error: string } {
  if (typeof skillPath !== 'string' || !skillPath.trim()) return { ok: false, error: 'no path given' };
  let target: string;
  try { target = resolve(skillPath); } catch { return { ok: false, error: 'unreadable path' }; }

  const roots = [
    ...skillsRoots(opts.configDirs),
    join(homedir(), '.config', 'opencode', 'plugin'),
    join(homedir(), '.codex', 'plugins'),
    ...opts.cwds.filter(Boolean).flatMap((c) => [
      join(c, '.claude', 'skills'),
      join(c, '.opencode', 'plugin')
    ])
  ].map((r) => resolve(r));

  const root = roots.find((r) => target.startsWith(r + sep));
  if (!root) return { ok: false, error: 'That folder is not inside a skills directory this app manages.' };
  if (target === root) return { ok: false, error: 'refusing to delete the skills directory itself' };
  // t-537: the check above is LEXICAL, so a path running THROUGH a symlink inside the root (root/link/sub, the
  // link pointing elsewhere) passed it, statSync followed the link and rmSync deleted outside the root. So the
  // containment is also checked after resolving every ancestor through its symlinks (t-525 F4's helpers). The
  // last component is not resolved: when it is a link, only the link goes (below), never what it points at.
  const realRoot = realpathLoose(root);
  const realEntry = join(realpathLoose(dirname(target)), basename(target));
  if (realEntry === realRoot || !isInside(realRoot, realEntry)) {
    return { ok: false, error: 'That folder is not inside a skills directory this app manages.' };
  }
  if (!existsSync(target)) return { ok: false, error: 'Already gone.' };

  // A directory must look like a skill; a plugin entry must be a plain file.
  try {
    const st = statSync(target);
    if (st.isDirectory()) {
      if (!existsSync(join(target, 'SKILL.md'))) {
        return { ok: false, error: 'That folder has no SKILL.md — refusing to delete it.' };
      }
    } else if (!st.isFile()) {
      return { ok: false, error: 'Not a file or folder this app will remove.' };
    }
  } catch { return { ok: false, error: 'could not inspect that path' }; }

  try {
    // t-537: a symlink is unlinked, never recursed into, so whatever it points at survives.
    if (lstatSync(target).isSymbolicLink()) unlinkSync(target);
    else rmSync(target, { recursive: true, force: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
