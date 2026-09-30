// t-948 (the human: «que las cuentas al iniciar sesión se pueda poner al lado un nombre que se
// relacione a la misma, así sé a cuál referirnos (porque puede ser el email o nombre de usuario)»).
//
// Each account shows WHO is logged in (the email its login recorded) next to a name the operator
// gives it, in Settings > Accounts, in the login step, and in every picker/card that already goes
// through shownAccountLabel. The reading is confined to main/accountIdentity.ts and returns ONE
// sanitized field; these tests hold that line by behaviour (a token planted next to the email
// never comes back) as well as by the static guards the older modules already had.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const shared = loadTs('src/shared/claudeProfiles.ts');
const codexShared = loadTs('src/shared/codexAccounts.ts');
const ident = loadTs('src/main/accountIdentity.ts');
const mainAcc = loadTs('src/main/claudeProfiles.ts');
const codexMain = loadTs('src/main/codexAccounts.ts');

const SECRET = 'sk-ant-oat01-THIS-MUST-NEVER-COME-BACK';
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't948-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u(payload)}.${'s'.repeat(43)}`;
const writeJson = (file, o) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(o)); };

// ── the shared gate ─────────────────────────────────────────────────────────

test('t948: sanitizeAccountIdentity keeps an email or a user name, and refuses anything token-shaped', () => {
  const s = shared.sanitizeAccountIdentity;
  assert.equal(s(' ana@example.com '), 'ana@example.com');
  assert.equal(s('ana_dev'), 'ana_dev');
  for (const bad of [undefined, null, 42, {}, '', '   ', 'ana @x.com', 'a\nb', 'x'.repeat(255),
    jwt({ email: 'ana@x.com' }), SECRET, 'ghp_abcdefghijklmnopqrstuvwxyz0123456789']) {
    assert.equal(s(bad), undefined, `refused: ${String(bad).slice(0, 30)}`);
  }
});

test('t948: a profile keeps a valid identity through sanitize, drops a token-shaped one, drops any other field', () => {
  const [p] = shared.sanitizeClaudeProfiles([{ id: 'cuenta-2', label: 'Trabajo', configDir: '/x', identity: 'ana@x.com', token: SECRET }]);
  assert.deepEqual(p, { id: 'cuenta-2', label: 'Trabajo', configDir: '/x', identity: 'ana@x.com' });
  const [q] = shared.sanitizeClaudeProfiles([{ id: 'cuenta-3', label: 'B', configDir: '/y', identity: SECRET }]);
  assert.deepEqual(q, { id: 'cuenta-3', label: 'B', configDir: '/y' });
});

test('t948: labelWithIdentity puts the identity next to the name, once', () => {
  assert.equal(shared.labelWithIdentity('Trabajo', 'ana@x.com'), 'Trabajo · ana@x.com');
  assert.equal(shared.labelWithIdentity('Trabajo', undefined), 'Trabajo');
  assert.equal(shared.labelWithIdentity('ana@x.com', 'ana@x.com'), 'ana@x.com', 'not twice when the name IS the identity');
});

// ── the readers ─────────────────────────────────────────────────────────────

test('t948: claudeIdentity reads oauthAccount.emailAddress from a profile dir, and nothing else comes back', (t) => {
  const dir = path.join(tmp(t), 'profile');
  writeJson(path.join(dir, '.claude.json'), {
    oauthAccount: { emailAddress: 'ana@x.com', accountUuid: 'u-1', organizationName: 'Org' },
    primaryApiKey: SECRET
  });
  fs.writeFileSync(path.join(dir, '.credentials.json'), SECRET);
  assert.equal(ident.claudeIdentity(dir), 'ana@x.com');
});

test('t948: the CLI\'s own login keeps its record BESIDE the dir (~/.claude -> ~/.claude.json), derived from the dir', (t) => {
  const home = tmp(t);
  const builtin = path.join(home, '.claude');
  fs.mkdirSync(builtin);
  writeJson(path.join(home, '.claude.json'), { oauthAccount: { emailAddress: 'main@x.com' } });
  assert.equal(ident.claudeRecordPath(builtin, { builtin: true }), path.join(home, '.claude.json'));
  assert.equal(ident.claudeRecordPath(builtin + '/', { builtin: true }), path.join(home, '.claude.json'));
  assert.equal(ident.claudeIdentity(builtin, { builtin: true }), 'main@x.com');
  assert.equal(ident.claudeIdentity(builtin), undefined, 'not inside the dir');
});

test('t948: claudeIdentity is undefined for no record, a broken one, an API-key login, or a token where the email goes', (t) => {
  const root = tmp(t);
  assert.equal(ident.claudeIdentity(path.join(root, 'missing')), undefined);
  const broken = path.join(root, 'broken');
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, '.claude.json'), '{not json');
  assert.equal(ident.claudeIdentity(broken), undefined);
  const apiKey = path.join(root, 'apikey');
  writeJson(path.join(apiKey, '.claude.json'), { primaryApiKey: SECRET });
  assert.equal(ident.claudeIdentity(apiKey), undefined);
  const hostile = path.join(root, 'hostile');
  writeJson(path.join(hostile, '.claude.json'), { oauthAccount: { emailAddress: SECRET } });
  assert.equal(ident.claudeIdentity(hostile), undefined, 'a token in the email field is refused by the gate');
});

test('t948: a new login is seen on the next listing (the memo follows the file, not the first read)', (t) => {
  const dir = path.join(tmp(t), 'p');
  writeJson(path.join(dir, '.claude.json'), { oauthAccount: { emailAddress: 'old@x.com' } });
  assert.equal(ident.claudeIdentity(dir), 'old@x.com');
  writeJson(path.join(dir, '.claude.json'), { oauthAccount: { emailAddress: 'new-account@x.com' } });
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(dir, '.claude.json'), later, later);
  assert.equal(ident.claudeIdentity(dir), 'new-account@x.com');
  fs.rmSync(path.join(dir, '.claude.json'));
  assert.equal(ident.claudeIdentity(dir), undefined, 'logged out: no stale identity');
});

test('t948: codexIdentity decodes ONLY the email claim of tokens.id_token; the tokens never come back', (t) => {
  const dir = path.join(tmp(t), 'work');
  writeJson(path.join(dir, 'auth.json'), {
    OPENAI_API_KEY: SECRET,
    tokens: { id_token: jwt({ email: 'bob@x.com', sub: 'user-1' }), access_token: SECRET, refresh_token: SECRET, account_id: 'acc' }
  });
  const got = ident.codexIdentity(dir);
  assert.equal(got, 'bob@x.com');
  assert.ok(!String(got).includes('sk-'), 'nothing token-shaped');
});

test('t948: codexIdentity is undefined for no file, garbage bytes, no id_token, a malformed one, or an oversized file', (t) => {
  const root = tmp(t);
  assert.equal(ident.codexIdentity(path.join(root, 'none')), undefined);
  const garbage = path.join(root, 'garbage');
  fs.mkdirSync(garbage);
  fs.writeFileSync(path.join(garbage, 'auth.json'), Buffer.from([0x00, 0xff, 0xfe, 0x13]));
  assert.equal(ident.codexIdentity(garbage), undefined);
  const apiKeyOnly = path.join(root, 'key');
  writeJson(path.join(apiKeyOnly, 'auth.json'), { OPENAI_API_KEY: SECRET, tokens: null });
  assert.equal(ident.codexIdentity(apiKeyOnly), undefined);
  const malformed = path.join(root, 'malformed');
  writeJson(path.join(malformed, 'auth.json'), { tokens: { id_token: 'a.%%%.c' } });
  assert.equal(ident.codexIdentity(malformed), undefined);
  const big = path.join(root, 'big');
  writeJson(path.join(big, 'auth.json'), { tokens: { id_token: jwt({ email: 'big@x.com' }) }, pad: 'x'.repeat(300 * 1024) });
  assert.equal(ident.codexIdentity(big), undefined);
  assert.equal(ident.jwtEmailClaim(jwt({ email: 'c@x.com' })), 'c@x.com');
  assert.equal(ident.jwtEmailClaim('only.two'), undefined);
});

// ── Claude: listing, persistence, IPC ───────────────────────────────────────

test('t948: listing carries each profile\'s and the builtin\'s identity, and a stale cached one is dropped', (t) => {
  const root = tmp(t);
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  fs.mkdirSync(a); fs.mkdirSync(b);
  const who = { [a]: 'ana@x.com', [path.join(root, 'builtin')]: 'main@x.com' };
  const cfg = { claudeProfiles: [
    { id: 'cuenta-2', label: 'Trabajo', configDir: a },
    { id: 'cuenta-3', label: 'Personal', configDir: b, identity: 'gone@x.com' }
  ] };
  const seen = [];
  const l = mainAcc.listClaudeProfiles(cfg, {
    builtinDir: path.join(root, 'builtin'), legacyDir: path.join(root, 'nolegacy'),
    identityOf: (dir, builtin) => { seen.push([dir, builtin]); return who[dir]; }
  });
  assert.equal(l.profiles[0].identity, 'ana@x.com');
  assert.equal('identity' in l.profiles[1], false, 'logged out now: the cached identity is not shown');
  assert.equal(l.builtin.identity, 'main@x.com');
  assert.deepEqual(seen.find(([d]) => d === path.join(root, 'builtin')), [path.join(root, 'builtin'), true], 'the builtin is read as builtin');
});

test('t948: the list handler caches a changed identity in the config (so pickers and cards can show it), and writes nothing when unchanged', (t) => {
  const root = tmp(t);
  const a = path.join(root, 'a');
  fs.mkdirSync(a);
  let cfg = { claudeProfiles: [{ id: 'cuenta-2', label: 'Trabajo', configDir: a }] };
  const writes = [];
  const handlers = {};
  mainAcc.registerClaudeProfileIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    readConfig: () => cfg,
    writeConfig: (patch) => { writes.push(patch); cfg = { ...cfg, ...patch }; },
    userDataDir: () => root,
    spawnLogin: () => ({ ok: true, ptyId: 'x' }),
    identityOf: (dir) => (dir === a ? 'ana@x.com' : undefined)
  });
  handlers['claudeProfiles:list']();
  assert.equal(writes.length, 1);
  assert.equal(cfg.claudeProfiles[0].identity, 'ana@x.com');
  handlers['claudeProfiles:list']();
  assert.equal(writes.length, 1, 'unchanged: no write');
  // renaming keeps the identity
  handlers['claudeProfiles:rename']({}, 'cuenta-2', 'Cliente A');
  assert.deepEqual(cfg.claudeProfiles[0], { id: 'cuenta-2', label: 'Cliente A', configDir: a, identity: 'ana@x.com' });
});

test('t948: profilesWithFreshIdentity is null when nothing moved, and clears an identity the login no longer has', () => {
  const cfg = { claudeProfiles: [{ id: 'cuenta-2', label: 'T', configDir: '/a', identity: 'ana@x.com' }] };
  const same = { profiles: [{ id: 'cuenta-2', label: 'T', configDir: '/a', identity: 'ana@x.com', login: 'logged-in', isDefault: false }] };
  assert.equal(mainAcc.profilesWithFreshIdentity(cfg, same), null);
  const gone = { profiles: [{ id: 'cuenta-2', label: 'T', configDir: '/a', login: 'logged-out', isDefault: false }] };
  assert.deepEqual(mainAcc.profilesWithFreshIdentity(cfg, gone), [{ id: 'cuenta-2', label: 'T', configDir: '/a' }]);
});

// ── Codex: names in the config, identity in the listing ─────────────────────

function codexIpc(t, { labels = {}, identityOf } = {}) {
  const home = tmp(t);
  let cfg = { codexAccountLabels: labels };
  const writes = [];
  const handlers = {};
  codexMain.registerCodexAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => home,
    spawnLogin: () => ({ ok: true, ptyId: 'x' }),
    readConfig: () => cfg,
    writeConfig: (patch) => { writes.push(patch); cfg = { ...cfg, ...patch }; },
    ...(identityOf ? { identityOf } : {})
  });
  return { home, handlers, writes, cfg: () => cfg };
}

test('t948: the Codex listing carries each account\'s name and, only when logged in, its identity', (t) => {
  const { home, handlers } = codexIpc(t, { labels: { work: 'Trabajo', default: 'Personal' }, identityOf: (dir) => `${path.basename(dir)}@x.com` });
  fs.mkdirSync(path.join(home, '.codex-accounts', 'work'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex-accounts', 'work', 'auth.json'), 'x');
  fs.mkdirSync(path.join(home, '.codex-accounts', 'empty'), { recursive: true });
  const list = handlers['accounts:codexList']();
  const by = Object.fromEntries(list.map((e) => [e.name, e]));
  assert.equal(by.work.label, 'Trabajo');
  assert.equal(by.work.identity, 'work@x.com');
  assert.equal(by.default.label, 'Personal');
  assert.equal('identity' in by.default, false, '~/.codex is not logged in here');
  assert.equal('identity' in by.empty, false, 'no login, no identity read');
  assert.equal('label' in by.empty, false);
});

test('t948: codexRename sets and clears a name, refuses an invalid account name, and a removed account loses its name', (t) => {
  const { home, handlers, cfg } = codexIpc(t);
  fs.mkdirSync(path.join(home, '.codex-accounts', 'work'), { recursive: true });
  assert.equal(handlers['accounts:codexRename']({}, 'work', '  Trabajo ').ok, true);
  assert.deepEqual(cfg().codexAccountLabels, { work: 'Trabajo' });
  assert.equal(handlers['accounts:codexRename']({}, 'default', 'Personal').ok, true);
  assert.equal(handlers['accounts:codexRename']({}, '../etc', 'x').ok, false);
  assert.equal(handlers['accounts:codexRename']({}, 'Work', 'x').ok, false, 'not the exact slug');
  assert.equal(handlers['accounts:codexRename']({}, 'default', '').ok, true);
  assert.deepEqual(cfg().codexAccountLabels, { work: 'Trabajo' }, 'an empty name clears it');
  assert.equal(handlers['accounts:codexRemove']({}, 'work').ok, true);
  assert.deepEqual(cfg().codexAccountLabels, {}, 'the trashed account takes its name with it');
});

test('t948: sanitizeCodexAccountLabels keeps valid names only, and writeConfig applies it', () => {
  assert.deepEqual(codexShared.sanitizeCodexAccountLabels({ work: ' T ', default: 'P', '../x': 'bad', Work: 'bad', empty: '  ', n: 5 }),
    { work: 'T', default: 'P' });
  assert.deepEqual(codexShared.sanitizeCodexAccountLabels(null), {});
  assert.match(read('src/main/config.ts'), /if \(patch\.codexAccountLabels !== undefined\) next\.codexAccountLabels = sanitizeCodexAccountLabels\(patch\.codexAccountLabels\);/);
});

// ── where it shows ──────────────────────────────────────────────────────────

test('t948: every surface through shownAccountLabel shows the identity; the agent cards look it up too', () => {
  const helper = read('src/renderer/src/i18n/shownAccountLabel.ts');
  assert.match(helper, /labelWithIdentity\(p\.id \? accountLabel\(/, 'the one helper adds the identity');
  assert.match(helper, /profileById\(cfg, agent\.account\)\?\.identity/, 'agent cards and the roster pass the cached identity');
  for (const f of ['AddAgentModal', 'EditAgentModal']) {
    assert.match(read(`src/renderer/src/components/${f}.tsx`),
      /codexAccountNames\.map\(\(n\) => \(\{ id: n, label: codexAccountInfo\[n\]\?\.label \?\? n, identity: codexAccountInfo\[n\]\?\.identity \}\)\)/,
      `${f}: Codex options carry the name and the identity`);
  }
});

test('t948: the name is asked in the login step and editable in each row, for Claude and for Codex', () => {
  const cas = read('src/renderer/src/components/ClaudeAccountsSettings.tsx');
  assert.match(cas, /export function AccountAliasField\(/);
  assert.match(cas, /<AccountAliasField initial=\{p\.label\} onSave=\{\(label\) => rename\(p\.id, label\)\} \/>/, 'Claude row');
  assert.match(cas, /onSave=\{\(label\) => rename\(loginFor\.id, label\)\}/, 'Claude login overlay');
  assert.match(cas, /labelWithIdentity\(t\('settings\.claudeAccounts\.builtin'\), listing\.builtin\.identity\)/, 'the CLI\'s own login shows who too');
  const cx = read('src/renderer/src/components/CodexAccountsSettings.tsx');
  assert.match(cx, /<AccountAliasField allowEmpty initial=\{entry\.label \?\? ''\} onSave=\{\(l\) => rename\(entry\.name, l\)\} \/>/, 'Codex row');
  assert.match(cx, /onSave=\{\(l\) => rename\(loginFor\.name, l\)\}/, 'Codex login overlay');
  assert.match(cx, /labelWithIdentity\(label, entry\.identity\)/);
  assert.match(read('src/preload/index.ts'), /codexAccountsRename: \(account: string, label: string\)/);
});

// ── the line that stays ─────────────────────────────────────────────────────

test('t948: the login probes stay existence-only; the one reader never opens the credential file and never logs', () => {
  assert.doesNotMatch(read('src/main/claudeProfiles.ts'), /readFile|createReadStream|openSync|readdir/);
  assert.doesNotMatch(read('src/shared/codexAccounts.ts'), /readFile|createReadStream|openSync/);
  const src = read('src/main/accountIdentity.ts');
  assert.doesNotMatch(src, /\.credentials\.json'|console\.|log\(/, 'no credential file by name, no logging');
  assert.match(src, /sanitizeAccountIdentity\(pick\(/, 'everything returned passes the shared gate');
  // the explainers no longer promise what is not true: Codex's says it reads only the email
  for (const c of ['en', 'es-AR']) {
    const s = JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).settings;
    assert.match(s.codexAccounts.explainer, c === 'en' ? /reads only the email/ : /lee solo el email/);
    assert.doesNotMatch(s.codexAccounts.explainer, c === 'en' ? /never sees/ : /nunca ve/);
  }
});

// ── Ryan's R1 (a7fe9425f) ───────────────────────────────────────────────────

test('t948 R1 M1: an account named like an Object.prototype key gets no inherited "name", and the listing survives the IPC clone', (t) => {
  const { home, handlers, writes } = codexIpc(t, { identityOf: () => undefined });
  for (const n of ['constructor', 'tostring', 'hasownproperty']) fs.mkdirSync(path.join(home, '.codex-accounts', n), { recursive: true });
  const list = handlers['accounts:codexList']();
  const ctor = list.find((e) => e.name === 'constructor');
  assert.ok(ctor, 'constructor is a valid slug and is listed');
  assert.equal('label' in ctor, false, 'no label inherited from Object');
  assert.doesNotThrow(() => structuredClone(list), 'what Electron does to an IPC reply');
  assert.equal(handlers['accounts:codexRemove']({}, 'constructor').ok, true);
  assert.equal(writes.length, 0, 'removing an unnamed account writes no config');
  // named on purpose: it is kept, and cleared on remove
  handlers['accounts:codexRename']({}, 'tostring', 'Ops');
  assert.equal(handlers['accounts:codexList']().find((e) => e.name === 'tostring').label, 'Ops');
  assert.doesNotThrow(() => structuredClone(handlers['accounts:codexList']()));
});

test('t948 R1 M2: the pickers\' default Codex option carries its name and identity; the no-id label still gets the identity', () => {
  assert.equal(shared.labelWithIdentity('Personal', 'personal@example.test'), 'Personal · personal@example.test');
  const helper = read('src/renderer/src/i18n/shownAccountLabel.ts');
  assert.match(helper, /return labelWithIdentity\(p\.id \? accountLabel\(\{ id: p\.id, label: p\.label \}, t, defaultWordings\) : p\.label, p\.identity\);/,
    'an entry with no id is worded by the caller AND gets the identity');
  for (const [f, tn] of [['AddAgentModal', 'tr'], ['EditAgentModal', 't']]) {
    const src = read(`src/renderer/src/components/${f}.tsx`);
    assert.ok(src.includes(`{ id: undefined, label: codexAccountInfo.default?.label ?? ${tn}('addAgent.accountDefaultCodex'), identity: codexAccountInfo.default?.identity }`), `${f}: default option`);
    assert.match(src, /setCodexAccountInfo\(Object\.fromEntries\(list\.map\(/, `${f}: 'default' metadata is kept, not filtered away`);
  }
});
