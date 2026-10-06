'use strict';

/**
 * COMMENTS THAT DESCRIBE A SENDER THAT IS NOT THERE.
 *
 * The pattern has now bitten three times: upstream replaces a producer, the
 * consumer and its comment stay, and the comment keeps announcing the producer
 * in the present tense. It is worse than no comment, because it is evidence —
 * t-404 spent an afternoon following one of these to a channel nothing emits.
 *
 * Two claims are pinned here, both measured rather than read:
 *   1. 'hive:enqueueToAgent' has NO emitter. The comments now say so; if someone
 *      adds one, this goes red and the comments must change back.
 *   2. The Stop boundary returns `{}` — no {decision:'block'} continuation. The
 *      codex preset promised "Stop→drain works natively, exactly like Claude",
 *      and the continuation it named was removed on purpose (it bypassed
 *      terminal-draft/HITL safety and could spend credits mid-answer).
 *
 * WHAT THIS DOES NOT PROVE: that the terminal-handoff path WORKS end to end.
 * That an emitter exists is checked; that its payload reaches a REPL needs the
 * app. The claim under test is only about which channels have senders.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');

// electron is imported for `Notification`; hooks.ts is otherwise plain Node.
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [],
  exports: { Notification: class { constructor() {} show() {} static isSupported() { return false; } } }
};

const loadTs = require('./load-ts.cjs');
const { HookServer } = loadTs('src/main/hooks.ts');

/** Every .ts/.tsx under src/, comments stripped — a name in prose is not a use. */
function sources() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) {
        const raw = fs.readFileSync(path.join(root, rel), 'utf8');
        out.push([rel, raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')]);
      }
    }
  })('src');
  return out;
}

/** Files that SEND on an IPC channel.
 *
 *  The shapes main actually uses are `emit?.('ch', …)`, `getWebContents()?.send('ch', …)`
 *  and `sendTo?.()?.send('ch', …)` — the optional-call `?.(` is why a naive
 *  /send\('ch'/ finds nothing. Getting this wrong is not hypothetical: t-403
 *  reported 21 false "listened but never emitted" findings from exactly that
 *  regex, which is why the positive control below is not optional. */
const sendersOf = (channel) => sources()
  .filter(([, code]) => new RegExp(`(send|emit)\\s*(<[^>]*>)?\\s*\\??\\.?\\(\\s*['"\`]${channel}['"\`]`).test(code))
  .map(([rel]) => rel);

test("'hive:enqueueToAgent' has no sender — the comments now say so, and this keeps them honest", () => {
  // POSITIVE CONTROL FIRST. If the detector cannot find a sender that exists, a
  // clean "no senders" result means nothing at all. 'hive:terminalHandoff' is the
  // channel that REPLACED this one, and main really does emit it.
  const live = sendersOf('hive:terminalHandoff');
  assert.ok(live.length > 0,
    'the detector found no sender for a channel that HAS one — it cannot be trusted for the next assertion');
  assert.ok(live.some((f) => f.startsWith('src/main/')), `the live emitter must be in main (found: ${live.join(', ')})`);

  assert.deepEqual(sendersOf('hive:enqueueToAgent'), [],
    'something now emits hive:enqueueToAgent — the comments calling it a dead receiver are wrong again');
});

test('the dead receiver itself is KEPT — this is about the comment, not a deletion', () => {
  // t-395: inherited surface upstream still carries, costing nothing. Deleting it
  // would be a second, separate decision that nobody took.
  const preload = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8');
  assert.match(preload, /ipcRenderer\.on\('hive:enqueueToAgent'/, 'the receiver was removed rather than corrected');
  assert.match(preload, /onHiveEnqueue:/, 'and so was the API it is exposed under');
});

/** Call sites of a name, comments stripped, excluding its own definition line. */
/** Does THIS code declare `<member>(` inside `class <cls>`? Pure, so the control test below can
 *  feed it a two-class string instead of needing a fixture file.
 *
 *  Ownership is the NEAREST CLASS DECLARED BEFORE the member, not the file. angela found the
 *  difference by mutation (t-716 M3): with a file-wide `classRe.test(code) && memberRe.test(code)`,
 *  appending `class NotHiveManager { drainForStop(): void {} }` to hive.ts made a FALSE
 *  `HiveManager.drainForStop` citation pass green - the check promised "really declared" and
 *  delivered "declared somewhere in the same file".
 *
 *  The class scan is anchored to the start of a line, which is not cosmetic. Unanchored, it also
 *  matches prose and string literals. Over this file as `sources()` delivers it - comments already
 *  stripped - it finds 2 where anchored finds 1; the survivor is a string, and it happens to sit below
 *  the member. Anchored, exactly one. angela found that string case (t-716 LOW 1). The failure it would
 *  cause is a FALSE RED, the exact churn this card exists to remove, so it is removed rather than noted.
 *
 *  Brace balance was the obvious way to get the class BODY and it does NOT survive this tree:
 *  counting `{`/`}` over hive.ts never returns to depth 0, because string and regex literals carry
 *  unbalanced braces and stripping comments does not strip those. Measured, not guessed - it turned
 *  tests 4 and 5 red. Nearest-preceding-class needs no lexer and no brace inside a string can fool it. */
function declaresIn(code, cls, member) {
  const memberRe = new RegExp(`^[ \\t]*(?:(?:private|public|protected|static|async|readonly)\\s+)*${member}\\s*\\(`, 'gm');
  for (const m of code.matchAll(memberRe)) {
    let owner = null;
    for (const c of code.slice(0, m.index).matchAll(/^[ \t]*(?:export\s+)?class\s+(\w+)/gm)) owner = c[1];
    if (owner === cls) return true;
  }
  return false;
}

/** The file whose `class <cls>` declares `<member>(`, or null.
 *
 *  Reads sources() and NOT sourcesRaw(), so a DECLARATION must be code. angela measured how much of
 *  that is load-bearing (t-716 M7) and the honest answer is: less than the first draft of this
 *  comment claimed. `memberRe` is anchored at the start of a line, so a comment writing
 *  `drainForStop(` mid-sentence never satisfied it anyway. The unanchored half is the class scan:
 *  with prose included, a comment naming `class HiveManager` would be taken for an owner. Stripping
 *  comments keeps both halves honest - a guard, not the load-bearing wall. */
function declares(cls, member) {
  for (const [rel, code] of sources()) if (declaresIn(code, cls, member)) return rel;
  return null;
}

/** Like sources(), but with comments INTACT: the t-684 pin reads prose, not code. */
function sourcesRaw() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push([rel, fs.readFileSync(path.join(root, rel), 'utf8')]);
    }
  })('src');
  return out;
}

function commentsIn(raw) {
  const source = ts.createSourceFile('citation-probe.cjs', raw, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const comments = new Map();
  const add = (ranges) => {
    for (const range of ranges ?? []) comments.set(range.pos, raw.slice(range.pos, range.end));
  };
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(raw, node.pos));
    add(ts.getTrailingCommentRanges(raw, node.end));
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...comments].sort(([a], [b]) => a - b).map(([, comment]) => comment).join('\n');
}

/** Comments under test/, excluding executable string/template/regex literals.
 *
 * Reconstruction harnesses have to preserve historical source bytes inside string literals. The
 * t-718 repair itself added a paired `replaceOnce(from, to)` whose `to` contains the old forbidden
 * citation. That is data, not this test file's prose. TypeScript's parser resolves the otherwise
 * ambiguous `/` division-vs-regex boundary before we collect comment ranges from its nodes. */
function commentsRawUnder(base, start) {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(base, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith('.cjs')) {
        const raw = fs.readFileSync(path.join(base, rel), 'utf8');
        out.push([rel, commentsIn(raw)]);
      }
    }
  })(start);
  return out;
}

const testCommentsRaw = () => commentsRawUnder(root, 'test');

function callersOf(name) {
  const re = new RegExp(`\\b${name}\\s*\\(`);
  const decl = new RegExp(`(function|private|public|async)\\s+${name}\\s*\\(|\\b${name}\\s*\\([^)]*\\)\\s*:`);
  const out = [];
  for (const [rel, code] of sources()) {
    code.split('\n').forEach((line, i) => {
      if (re.test(line) && !decl.test(line)) out.push(`${rel}:${i + 1}`);
    });
  }
  return out;
}

test('drainForStop has NO callers — the whole Stop→drain family of claims rests on this', () => {
  // Four preset comments described a "Stop→drain" in the present tense: codex,
  // antigravity, opencode and crush. They are all false for ONE reason, and this
  // is it — the function that would return the continuation is never called, by
  // anyone, on any bridge. Pinned so that re-wiring it forces those comments to
  // change back rather than leaving four new lies.
  //
  // POSITIVE CONTROL FIRST: an absence is only a measurement if the counter can
  // find a presence. installCodexHooks is the neighbour with a real caller.
  const live = callersOf('installCodexHooks');
  assert.ok(live.length > 0,
    'the caller counter found none for a method that HAS one — it is measuring its own blindness');

  assert.deepEqual(callersOf('drainForStop'), [],
    'drainForStop is wired again — the preset comments saying Stop→drain is gone must change with it');
});

test('t-716: prose cites drainForStop by SYMBOL, and the symbol it names is really declared', () => {
  // t-684 pinned this same invariant - that prose about drainForStop does not lie about the code -
  // but anchored it to a LINE NUMBER, and a line number is a fact about the tree that every
  // insertion ABOVE the method invalidates silently. It worked exactly as built: on 2026-09-18
  // C4 added 33 lines above the definition, moving it from 1875 to 1892 as the file stood that
  // day, and this went red on four citations that by then pointed at stopAllProxyBridges. Those two
  // numbers are the anecdote, not a claim about where the method is now - which is the whole point. The red was right and the fix was four
  // numbers - which is the problem, not the proof. Five Teams cuts remain and several touch this
  // file, so the ANCHOR is replaced rather than the numbers corrected again.
  //
  // A symbol anchor follows the code for free. What must not soften is the teeth: naming a symbol
  // that does not exist has to be as red as citing a line that moved.
  //
  // CONVENTION THIS RELIES ON, stated because it is an assumption and not a law: a citation is
  // written `Class.member` with the class CAPITALISED. Lowercase prose - `hiveManager.drainForStop`
  // - is invisible to this scan (angela, t-716 M6). She measured the tree rather than trusting the
  // reasoning: today there are exactly 4 capitalised occurrences, all of them prose, zero code. So
  // the scan neither misses a citation nor counts a call site - TODAY. Write new citations this way.
  const bySymbol = [];
  const byLine = [];
  for (const [rel, code] of sourcesRaw()) {
    for (const m of code.matchAll(/\bdrainForStop\b[^\n]*?\bhive\.ts:(\d+)/g)) byLine.push([rel, Number(m[1])]);
    for (const m of code.matchAll(/\b([A-Z]\w*)\.(drainForStop)\b/g)) bySymbol.push([rel, m[1], m[2]]);
  }

  // POSITIVE CONTROL: an all-pass is only a measurement if the scan found citations at all.
  assert.ok(bySymbol.length >= 4,
    `the scanner found ${bySymbol.length} symbol citations of drainForStop; it used to find 4, so it is measuring its own blindness`);

  // (a) The FORM is refused, not merely wrong values: a correct number today rots on the next edit
  // above it, and nothing reads it in between.
  assert.deepEqual(byLine, [],
    `prose cites drainForStop by line again (${byLine.map(([r, l]) => `${r} -> hive.ts:${l}`).join(', ')}) - cite HiveManager.drainForStop instead`);

  // (b) The anchor has to resolve, or this trades a pin that churns for one that never speaks.
  for (const [rel, cls, member] of bySymbol) {
    assert.ok(declares(cls, member),
      `${rel} cites ${cls}.${member}, but no class ${cls} under src/ declares ${member}(`);
  }
});

test('t-718/t-719: no prose under src/ or test/ cites a line number - an anchor has to travel with the code', (t) => {
  // t-684 pinned four `hive.ts:<line>` citations and t-716 replaced their anchor with a symbol.
  // This is the same rule at tree scale, and it is a rule about the FORM: a line number is the one
  // anchor that does not move with the code, so every edit above it invalidates it in silence.
  //
  // It is not hypothetical. Clearing them (t-718) found citations that had drifted far enough to land
  // on an unrelated method - ensureAgent's number had come to point at holdsLock - and one that was
  // worse than stale: it named the wrong FILE, sending a reader to hooks.ts for a transition that
  // lives in the renderer. A stale number announces itself on arrival; a wrong address makes you
  // doubt yourself first. The count of how many were broken lives in the card, not here: a tally in
  // prose is the same kind of claim this pin exists to distrust, and this one had already drifted
  // between two tellings before anyone read it.
  const CITATION = /\b[\w.-]+\.tsx?:\d+/g;

  // POSITIVE CONTROL: this asserts an ABSENCE, so it is worth nothing unless the scanner can be shown
  // to find one. A detector that matches nothing would pass this test on an empty tree and on a rotten
  // one alike.
  // A positive control has to plant EVERY form the pin claims to reject, not one representative of
  // them. A control that proves the detector sees one of two forms certifies half an instrument, and
  // its green cannot be told apart from a clean tree: both look the same from outside.
  //
  // Measured, not feared: angela's M-D deleted the `x?` and planted a `.tsx:` citation, and this file
  // stayed 8/8. Worse, that blind spot is the exact one my own audit grep had before this pin existed
  // - it matched `.ts:` only, missed a `.tsx:` citation, and I reported the tree clean when it was
  // not. The control was written after that happened and still did not cover it.
  const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't719-citation-probe-'));
  t.after(() => fs.rmSync(probeRoot, { recursive: true, force: true }));
  fs.writeFileSync(path.join(probeRoot, 'probe.cjs'),
    "// see hooks.ts:220 for the Stop arm\n" +
    "/* see AddAgentModal.tsx:236 for the rebuild */\n" +
    "replaceOnce(s, 'usePtyParser.ts', 'usePtyParser.ts:155');\n", 'utf8');
  fs.writeFileSync(path.join(probeRoot, 'regex-before-comment.cjs'),
    "const re = /lastWindowLoss = `\\$\\{isFloor \\? 'floor' : 'primary'\\}:\\$\\{how\\}`;/;\n" +
    "// see afterRegex.ts:42 even though a backtick-bearing regex came first\n" +
    "const x = 1; // see trailing.ts:99 on the same line as code\n", 'utf8');
  const probeComments = commentsRawUnder(probeRoot, '').map(([, comments]) => comments).join('\n');
  assert.deepEqual([...probeComments.matchAll(CITATION)].map((m) => m[0]).sort(),
    ['AddAgentModal.tsx:236', 'afterRegex.ts:42', 'hooks.ts:220', 'trailing.ts:99'],
    'the test/ walker must see every rejected extension, post-regex and trailing prose while excluding historical string data');
  for (const rel of ['test/t517a-monitor-stat-cards.test.cjs', 'test/t532-card-tail.test.cjs']) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal((raw.match(/'          \(usePtyParser\.ts:155, `if \(isGod\)`\), and AgentDetailPanel returns\\n'/g) || []).length, 1,
      `${rel} must retain the one historical reconstruction literal that cannot be rewritten`);
    assert.doesNotMatch(commentsIn(raw), /usePtyParser\.ts:155/,
      `${rel}'s historical literal leaked into the prose scan`);
  }

  const offenders = [];
  for (const [rel, code] of sourcesRaw()) {
    for (const m of code.matchAll(CITATION)) offenders.push(`${rel}: ${m[0]}`);
  }
  // t-2003 (god, 0.4.674): test/repro/ ONLY is exempt. Those files are upstream repros (HarnessMD/munder-difflin) that we keep
  // byte-identical, and their line numbers cite UPSTREAM's tree, not ours: rewriting them would make them stop being the
  // upstream file. The exemption is this one prefix and nothing else; src/ and the rest of test/ are scanned as before.
  // With no test/repro/ at all, nothing is skipped.
  const UPSTREAM_REPROS = 'test/repro/';
  for (const [rel, comments] of testCommentsRaw()) {
    if (rel.startsWith(UPSTREAM_REPROS)) continue;
    for (const m of comments.matchAll(CITATION)) offenders.push(`${rel}: ${m[0]}`);
  }
  assert.deepEqual(offenders, [],
    `prose under src/ or test/ cites line numbers again: ${offenders.join(', ')} - cite something that travels ` +
    'with the code instead (a declared symbol, or a literal that occurs once in the file named)');
});

test('t-716 CONTROL: the symbol resolver discriminates, so the pin above can actually fail', () => {
  // The check above is only worth its green if `declares` can say no. Verified here in BOTH
  // directions and permanently, rather than once by hand at authoring time: that is the whole
  // difference between a guard and a decoration.
  assert.ok(declares('HiveManager', 'drainForStop'),
    'the resolver cannot find a member that IS declared - it would wave through any citation');
  assert.equal(declares('HiveManager', 'drainForStopNothingDeclaresThis'), null,
    'the resolver answered for a fabricated MEMBER - a citation naming nothing would pass');
  assert.equal(declares('NoSuchClassExistsAnywhere', 'drainForStop'), null,
    'the resolver answered for a fabricated CLASS - a citation naming nothing would pass');

  // angela's M3 and Andy's variant B, kept as PERMANENT cases rather than mutations someone has to
  // remember to redo: a member of ANOTHER class in the same file must not answer for this one.
  // Shaped like real source, because memberRe is anchored at the start of a line - that anchor is
  // what stops a member name matching mid-sentence in prose, and it is also why the inline form
  // `class Other { beta() {} }` goes red for the WRONG reason (Andy, t-716): the member never sits
  // at the start of a line, so nothing is being tested. Members get their own line here on purpose.
  const twoClasses = [
    'class Real {', '  alpha() {}', '}',
    'class Other {', '  beta() {}', '}', ''
  ].join('\n');
  assert.ok(declaresIn(twoClasses, 'Real', 'alpha'),
    'the resolver cannot see a member that IS in the named class');
  assert.equal(declaresIn(twoClasses, 'Real', 'beta'), false,
    'a member of a DIFFERENT class in the same file resolved - the resolver is file-scoped again (t-716 M3)');

  // angela's LOW 1, also permanent: a `class X` written inside a STRING must not become an owner.
  // hive.ts really does contain six of these in prose and template literals; unanchored, the nearest
  // one before a member wins and the member is disowned - a false red, on a line nobody edited.
  const stringPoison = [
    'class Real {',
    '  msg = `see the class Fake below`;',
    '  alpha() {}',
    '}', ''
  ].join('\n');
  assert.ok(declaresIn(stringPoison, 'Real', 'alpha'),
    'a `class X` inside a string stole ownership - the class scan lost its line anchor (t-716 LOW 1)');
});

/** A HookServer wired with the smallest collaborators its own constructor
 *  documents as "optional so tests can omit it" — plus the few methods the
 *  dispatch calls unconditionally, learned by running it. */
const collaborators = () => ({
  hive: {
    recordSession: () => {}, lastSession: () => undefined, appendLog: () => {},
    noteHookSeen: () => {}, isGod: () => false, standingGoal: () => null,
    clearDegraded: () => {} // t-392d: a readable hook event clears the agent's degraded notice
  },
  // `deny: true` on every tool: this is the CONTROL, not the subject. It gives
  // the dispatch one event it must answer with content.
  control: {
    toolDecision: () => ({ deny: true, reason: 'paused by the operator' }),
    takeSteer: () => null, shouldHalt: () => false, noteHalted: () => {}
  }
});

const dispatch = (payload) => {
  const { hive, control } = collaborators();
  return new HookServer(hive, () => null, () => ({}), control).handle({
    cwd: '/tmp', session_id: 's1', agent_id: 'jim-1', tool_name: 'Bash', tool_input: {}, ...payload
  });
};

test('the control: `{}` is an ANSWER here, not the shape everything returns', () => {
  // WITHOUT THIS THE NEXT TEST IS A DECORATIVE GREEN, and that is measured, not
  // imagined: with a thinner set of stubs EVERY event came back `{}` — Stop,
  // SessionStart, PreToolUse and a nonsense event alike — so an assertion that
  // "Stop returns {}" would have passed against a build with no Stop arm at all.
  // The HITL gate is the discriminator: same server, same stubs, one event that
  // must answer with content.
  const denied = dispatch({ hook_event_name: 'PreToolUse' });
  assert.equal(denied?.hookSpecificOutput?.permissionDecision, 'deny',
    'the dispatch answers every event with {} — it cannot tell the Stop arm from a fallthrough');
});

test('the Stop boundary returns no continuation — "Stop→drain" is not what this tree does', () => {
  // The codex preset promised a Stop hook returning {decision:'block',reason} to
  // continue with unread mail, "exactly like Claude". That continuation was
  // removed on purpose: it bypassed terminal-draft/HITL safety and could spend
  // credits while a user was mid-answer. The comment outlived the mechanism.
  for (const payload of [
    { hook_event_name: 'Stop' },
    { hook_event_name: 'Stop', stop_hook_active: true },
    { hook_event_name: 'SubagentStop' }
  ]) {
    const out = dispatch(payload);
    assert.equal(typeof out, 'object', `${payload.hook_event_name} must still answer the shim`);
    assert.deepEqual(out, {},
      `${payload.hook_event_name} returned ${JSON.stringify(out)} — the removed continuation is back, `
      + 'and the preset comments that say it is gone have to change with it');
  }
});
