'use strict';

/**
 * t-835 — THE SEEDER LOOKED IN THE DEFAULT ACCOUNT'S DIRECTORY, ALWAYS.
 *
 * An agent running on a second Claude account gets CLAUDE_CONFIG_DIR=~/.claude-alt in
 * its PTY env (main/index.ts, the last env write before spawn), so the CLI writes its
 * transcripts to ~/.claude-alt/projects/<cwd key>/<sid>.jsonl. The seeder looked only
 * under ~/.claude/projects, found nothing, and the spawn dropped `--resume` and opened
 * a FRESH session — on every start, for both agents on that account, from 2026-09-17
 * through 0.4.651/.652/.653/.654/.655 (t-833, research/munder-difflin/t833-jim.md).
 *
 * WHY IT SURVIVED FIVE RELEASES: nothing errored. In this module "the transcript is not
 * there" and "this agent has no transcripts yet" are the same answer, and the only code
 * that said anything out loud was the branch for an id typed by hand in Add Agent. The
 * restore-on-restart path — the one every agent takes on every app start — was silent.
 * So the fix is two things, and they are tested as two things: look in the right dir,
 * and stop being quiet when the lookup fails.
 *
 * THE HAZARD THIS PINS (t3): the scan root and the seed TARGET are one decision. Teach
 * only the scan about the config dir and the seeder finds the transcript under
 * ~/.claude-alt and then copies it INTO ~/.claude/projects — resume still broken, and
 * another account's project dir now holds our file, inflating every caller that reads
 * that directory. A half-applied fix here is worse than none.
 *
 * WHAT THIS DOES NOT PROVE, said plainly rather than implied: no test here spawns a PTY
 * or runs the real CLI. The transcript.ts behaviour is exercised for real against fixture
 * directories; the index.ts wiring (which config dir is chosen, that it reaches the
 * seeder, that the fresh-session fall-back warns and logs) is pinned as SOURCE TEXT at
 * the call site, which is weaker than executing it and is labelled as such on each case.
 *
 * POSIX-only, like transcript-project-dir.test.cjs: the default root resolves through
 * os.homedir(), redirected here via $HOME, a knob Windows does not honour.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const {
  projectDir,
  seedSessionTranscript,
  resolveSessionCwd,
  sessionSearchDirs
} = loadTs('src/main/transcript.ts');

const SID = '15adeda5-6e94-4890-ae44-83ea31218d44';
const CWD = '/home/neindev8/Documentos';
const KEY = CWD.replace(/[^a-zA-Z0-9]/g, '-');

/** A throwaway $HOME holding both a default `.claude` and an alternative `.claude-alt`,
 *  so "found under the alt dir" can never be an accident of the default one existing. */
function withHome(run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t835-'));
  const prev = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home; // os.homedir() reads USERPROFILE, not HOME, on win32 (t-2154)
  const def = path.join(home, '.claude');
  const alt = path.join(home, '.claude-alt');
  fs.mkdirSync(path.join(def, 'projects', KEY), { recursive: true });
  fs.mkdirSync(path.join(alt, 'projects', KEY), { recursive: true });
  try {
    return run({
      home,
      def,
      alt,
      write: (root, key, sid) => {
        const dir = path.join(root, 'projects', key);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${sid}.jsonl`);
        fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd: CWD }) + '\n');
        return file;
      },
      has: (root, key, sid) => fs.existsSync(path.join(root, 'projects', key, `${sid}.jsonl`))
    });
  } finally {
    if (prev === undefined) delete process.env.HOME;
    else process.env.HOME = prev;
    if (prevProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevProfile;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- transcript.ts (real)

test('t1: a transcript under an ALTERNATIVE config dir is found, and --resume can attach', () => {
  withHome(({ alt, write }) => {
    write(alt, KEY, SID);
    // The whole of t-833 in one assertion: this returned false in 0.4.655, which is why
    // Oscar and Kelly opened a fresh session on every single app start.
    assert.equal(seedSessionTranscript(CWD, SID, alt), true);
    assert.equal(projectDir(CWD, alt), path.join(alt, 'projects', KEY));
  });
});

test('t2: the SAME transcript is invisible when the config dir is not passed — the bug, pinned', () => {
  withHome(({ alt, write }) => {
    write(alt, KEY, SID);
    // Not a curiosity: this is the pre-fix behaviour, kept as a live case so that a future
    // change which silently reverts to "always ~/.claude" fails here instead of in a deploy.
    assert.equal(seedSessionTranscript(CWD, SID), false);
  });
});

test('t3: seeding across cwds under an alt config dir NEVER writes into the default account', () => {
  withHome(({ def, alt, write, has }) => {
    // Transcript exists under the alt root but in a DIFFERENT project dir (the Add Agent
    // "resume session" flow, #2), so the seeder must copy it across.
    write(alt, '-somewhere-else', SID);
    assert.equal(seedSessionTranscript(CWD, SID, alt), true);
    // The hazard is asserted FIRST on purpose. A fix applied to the scan root alone still
    // returns true and still copies — just into the wrong account — so if the positive
    // assertion ran first it would throw here and the report would read "not copied to the
    // alt dir", which describes a lookup miss. The defect is the DESTINATION, and the case
    // that fires has to be the one that says so.
    assert.equal(has(def, KEY, SID), false, 'must NOT be copied into ~/.claude/projects');
    assert.equal(has(alt, KEY, SID), true, 'copied into the ALT account project dir');
  });
});

test('t4: resolveSessionCwd reads the alt root too — the Add Agent auto-fill had the same blindness', () => {
  withHome(({ alt, write }) => {
    write(alt, '-somewhere-else', SID);
    assert.equal(resolveSessionCwd(SID, alt), CWD);
    assert.equal(resolveSessionCwd(SID), null, 'still blind when told nothing');
  });
});

test('t8: resolveSessionCwd searches EVERY root it is handed, and the newest wins across accounts', () => {
  withHome(({ def, alt, write }) => {
    // The Add Agent case the single-dir signature could not serve: the id is PASTED, so
    // there is no agent and no profile to read an account off. Handing the function one
    // dir means guessing which account the operator's id came from.
    write(alt, '-from-cuenta-2', SID);
    assert.equal(resolveSessionCwd(SID, [def, alt]), CWD, 'found in the second root');
    assert.equal(resolveSessionCwd(SID, [def]), null, 'and genuinely absent from the first');

    // Same id in two accounts (ids are UUIDs, so this should not happen — but the function
    // already promised most-recent-mtime wins, and that promise now spans accounts too).
    const older = write(def, '-from-cuenta-1', SID);
    fs.utimesSync(older, new Date(0), new Date(0));
    assert.equal(resolveSessionCwd(SID, [def, alt]), CWD);

    // An empty list is "I know of no accounts", not "search nothing": fall back to the
    // default root, which is exactly what the handler's catch-path hands over.
    write(def, KEY, 'aaaaaaaa-0000-4000-8000-000000000001');
    assert.equal(resolveSessionCwd('aaaaaaaa-0000-4000-8000-000000000001', []), CWD);
  });
});

test('t5: sessionSearchDirs names the dirs actually searched, under the given config dir', () => {
  withHome(({ alt, def }) => {
    const dirs = sessionSearchDirs(CWD, alt);
    assert.deepEqual(dirs, [path.join(alt, 'projects', KEY), path.join(alt, 'projects')]);
    // Omitted, it must describe the default root — the report and the lookup read the same
    // rule, so a warning can never name a directory the seeder did not look in.
    assert.deepEqual(sessionSearchDirs(CWD), [path.join(def, 'projects', KEY), path.join(def, 'projects')]);
  });
});

test('t6: the DEFAULT account keeps working untouched — no config dir, transcript in ~/.claude', () => {
  withHome(({ def, write }) => {
    write(def, KEY, SID);
    // Every agent on cuenta-1 takes this path. If the fix had moved the default, the bug
    // would simply have changed which half of the floor loses its history.
    assert.equal(seedSessionTranscript(CWD, SID), true);
    assert.equal(seedSessionTranscript(CWD, SID, ''), true, 'an empty config dir is the default, not a root');
  });
});

test("t7: Jim's guard — a FOREIGN transcript sitting in the default dir changes nothing", () => {
  withHome(({ def, alt, write, has }) => {
    // The arrangement the floor actually has, and the one a fixture with an empty default
    // dir cannot rule out: cuenta-1 agents share this cwd, so ~/.claude/projects/<key> is
    // populated — just never with OUR session. On 2026-09-25 that directory held four other
    // agents' transcripts while the two cuenta-2 agents' own files sat in ~/.claude-alt.
    write(alt, KEY, SID);
    write(def, KEY, 'c3d04e04-3bf9-42ee-990d-8c1a4d732b9d');
    const before = fs.readdirSync(path.join(def, 'projects', KEY)).sort();

    assert.equal(seedSessionTranscript(CWD, SID, alt), true, '--resume must attach');
    // ZERO new files under the default root: not "our copy is elsewhere too", none at all.
    assert.deepEqual(fs.readdirSync(path.join(def, 'projects', KEY)).sort(), before);
    assert.equal(has(def, KEY, SID), false);
    // And the foreign transcript is untouched — we neither read it nor moved it aside.
    assert.equal(has(def, KEY, 'c3d04e04-3bf9-42ee-990d-8c1a4d732b9d'), true);
  });
});

test('t9: the trim is load-bearing for the ENV route, which has no second belt', () => {
  withHome(({ def, alt, write }) => {
    // Angela's O2: her mutant of the trim survived, because she reached projectsRoot through a
    // PROFILE, and `addClaudeProfile` already trims the configDir it stores — a
    // second belt. But a profile is only ONE of the three sources of resumeConfigDir; the other
    // two are opts.env.CLAUDE_CONFIG_DIR and process.env.CLAUDE_CONFIG_DIR, and nothing trims an
    // environment variable. A stray space in a shell export is exactly how this arrives.
    // So the guard is not redundant — it is unbelted on the route this case uses, and the fix is
    // to pin it THERE rather than to delete it (t-824 deletes a guard the belt covers; this belt
    // does not reach here) or to pin it on the route where the other belt would mask the mutant.
    write(alt, KEY, SID);
    assert.equal(seedSessionTranscript(CWD, SID, `  ${alt}  `), true, 'a padded env value still resolves');

    // And the other half of the same trim: whitespace-only is ABSENT, not a root named " ".
    // Untrimmed, path.join(' ', 'projects') is a real relative path, so this would silently
    // resolve against the process cwd instead of falling back to the default account.
    write(def, KEY, SID);
    assert.equal(seedSessionTranscript(CWD, SID, '   '), true, 'whitespace-only falls back to the default');
    assert.deepEqual(sessionSearchDirs(CWD, '   '), sessionSearchDirs(CWD));
  });
});

// ------------------------------------------------- index.ts wiring (SOURCE TEXT, weaker)

const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

test('c1: the spawn passes the effective config dir to the seeder (call site, not executed)', () => {
  assert.match(indexSrc, /seedSessionTranscript\(opts\.cwd, sid, resumeConfigDir\)/);
});

test('c2: the spawn hands the chooser the three sources it has (call site, not executed)', () => {
  // buildPtyEnv's layer 3 lets the profile win over an inherited CLAUDE_CONFIG_DIR, so the
  // seeder must decide the same way or it looks in a dir the CLI will not use.
  // THE ORDER ITSELF IS NO LONGER PINNED HERE. This case used to assert the inline `||` chain
  // by regex, and t-840 moved the decision into a pure function precisely because three
  // mutants of that chain survived every behavioural test and died only against the spelling.
  // What is left here is the only part a source pin can honestly make: the caller passes all
  // three sources. The order they are weighed in is pinned by behaviour in
  // t840-resume-config-dir.
  // t-2116 (F4, Jim's review): the first source is no longer JUST the profile's dir -- for a
  // real claudeAccount resolution with no profile (the no-profile/explicit-default case F1
  // fixed), it falls to the CLI's own default dir directly, never through opts.env/process.env
  // (those two are now reachable only for a non-claude spawn, where claudeAccount is null).
  assert.match(indexSrc, /resolveResumeConfigDir\(\s*claudeAccount\?\.profile\?\.configDir \?\? \(claudeAccount \? defaultClaudeDir\(\) : undefined\),\s*opts\.env,\s*process\.env\s*\)/);
});

test('c4: session:resolveCwd hands over every known config dir (call site, not executed)', () => {
  // A parameter with no caller is the mirror of a rule with no caller: it looks like the
  // fix is in and the dialog still auto-fills nothing for a second-account id.
  assert.match(indexSrc, /resolveSessionCwd\(sessionId, knownClaudeConfigDirs\(\)\)/);
  // The CONTENTS of that list moved to a pure function in t-840 (emptying the profile list
  // used to survive everything but a regex); what remains here is that the handler still
  // builds its list through it.
  assert.match(indexSrc, /configDirsFromListing\(listClaudeProfiles\(/);
});

test('c3: the restore-on-restart fall-back is no longer silent: warn + resume-fresh event', () => {
  assert.match(indexSrc, /kind: 'resume-fresh', agentId: opts\.hive\.id, sessionId: sid, dirs: searched/);
  assert.match(indexSrc, /const searched = sessionSearchDirs\(opts\.cwd, resumeConfigDir\)/);
  // The warning must name the dirs, not just say "not found" — that was the unactionable
  // half of t-833 even on the path that did speak up.
  assert.match(indexSrc, /\[resume\] \$\{opts\.hive\.id\}: session "\$\{sid\}" not found in \$\{searched\.join\(', '\)\}/);
});
