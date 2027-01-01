#!/usr/bin/env bash
# Release cut (pattern from t-881/t-918/t-939/t-943), PARAMETERIZED at 0.4.676 (FOLD of [Unreleased] + DATE: 0.4.677) from tools/cut675/cut675.sh (Kelly PASS):
# the version comes from NEW (OLD is read from package.json), the per-release text from KIT=tools/cut<NNN>/
# (changelog-section.md, release-notes.md; its updating.py rolls docs/UPDATING.md first).
# Run from the repo root: python3 tools/cut<NNN>/updating.py, then
#   NEW=<x.y.z> KIT=tools/cut<NNN> CARD=t-NNNN EXPECT=<sha> [DATE=YYYY-MM-DD] [DROP="t-AAAA t-BBBB"] tools/cut/cut.sh
# Nine files, ten sites: package.json, package-lock.json (x2), RELEASE.md (x3), docs/index.html,
# docs/llms.txt, src/shared/releaseDrop.ts DROP_VERSION + the SAME entry in
# test/t590-release-drop-i18n.test.cjs (chain extended), CHANGELOG.md, build/release-notes.md;
# docs/UPDATING.md is rewritten by hand BEFORE this runs and only asserted here.
set -euo pipefail
: "${NEW:?set NEW=<the version being cut, e.g. 0.4.676>}"
: "${KIT:?set KIT=tools/cut<NNN> (the per-release text)}"
: "${CARD:?set CARD=t-NNNN (the card named in the t590 cover-number chain)}"
OLD=$(node -p "require('./package.json').version")
[[ "$NEW" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "cut: NEW=$NEW is not x.y.z" >&2; exit 2; }
test "$OLD" != "$NEW" || { echo "cut: package.json is already $NEW" >&2; exit 3; }
echo "cut: $OLD -> $NEW (kit $KIT)"
HERE="$(cd "$KIT" && pwd)"
: "${EXPECT:?set EXPECT=<main sha god called final>}"
HEAD_SHA=$(git rev-parse HEAD)
case "$HEAD_SHA" in "$EXPECT"*) echo "cut: HEAD $HEAD_SHA matches EXPECT=$EXPECT";; *) echo "cut: HEAD $HEAD_SHA is not EXPECT=$EXPECT" >&2; exit 3;; esac
DIRTY=$(git status --porcelain | grep -v '^ M docs/UPDATING.md$' | grep -v '^?? node_modules$' || true)
test -z "$DIRTY" || { echo "cut: unexpected changes in the tree:" >&2; echo "$DIRTY" >&2; exit 3; }
NOTES="${NOTES:-$HERE/release-notes.md}"
SECTION="${SECTION:-$HERE/changelog-section.md}"
test -f "$NOTES" || { echo "no such notes file: $NOTES" >&2; exit 2; }
test -f "$SECTION" || { echo "no such section file: $SECTION" >&2; exit 2; }
echo "cut: notes=$NOTES section=$SECTION"
# PYTHONUTF8=1: without it, Windows Python's stdio falls back to the system
# codepage, which can't represent this script's own non-ASCII (Español,
# ñ, ü, ...) -- a raised AssertionError quoting that text gets mangled into
# U+FFFD on its way to stderr instead of printing cleanly (t-2154).
PYTHONUTF8=1 python3 - "$OLD" "$NEW" "$NOTES" "$SECTION" <<'PY'
import io, json, os, re, sys
OLD, NEW, NOTES, SECTION = sys.argv[1:5]
sec = io.open(SECTION, encoding='utf-8').read().rstrip() + '\n'
# t-2027 (0.4.677): [Unreleased] can carry bullets that landed with their cards. The kit's section marks where they go
# with <!-- UNRELEASED-ES --> / <!-- UNRELEASED-EN -->; each language's bullets (its own lead line dropped) replace
# the marker and [Unreleased] is emptied. A non-empty [Unreleased] with NO markers is refused: it used to end up
# glued under the new heading, with a second Español/English pair inside one release.
cl = io.open('CHANGELOG.md', encoding='utf-8').read(); a = '## [Unreleased]\n'; assert cl.count(a) == 1
ui = cl.index(a) + len(a); uj = cl.index('\n## [', ui)
ubody = cl[ui:uj].strip('\n')
MES, MEN = '<!-- UNRELEASED-ES -->', '<!-- UNRELEASED-EN -->'
if MES in sec or MEN in sec:
    assert sec.count(MES) == 1 and sec.count(MEN) == 1, 'the section must carry each UNRELEASED marker exactly once'
    assert ubody.count('**Español.**') == 1 and ubody.count('**English.**') == 1, '[Unreleased] is not one Español + one English block'
    assert ubody.index('**Español.**') < ubody.index('**English.**'), '[Unreleased] must have Español BEFORE English'
    ues, uen = ubody.split('\n**English.**', 1)
    def ubullets(part):
        # the lead is everything up to the first blank line; it must not hold a bullet (Jim N1: it would vanish)
        part = part.strip('\n'); assert '\n\n' in part, '[Unreleased]: a lead line with no blank line after it'
        k = part.index('\n\n'); lead = part[:k]
        assert not any(l.startswith('- ') for l in lead.split('\n')), '[Unreleased]: a bullet right under the lead line would be dropped with it'
        return part[k + 2:].strip('\n')
    sec = sec.replace(MES, ubullets(ues)).replace(MEN, ubullets('**English.**' + uen))
    print('cut: folded [Unreleased] into the new section')
else:
    assert ubody == '', '[Unreleased] is not empty and the section has no UNRELEASED markers: fold it'
DATE = os.environ.get('DATE', '')
if '@@DATE@@' in sec:
    assert re.match(r'^\d{4}-\d{2}-\d{2}$', DATE), 'the section has @@DATE@@: set DATE=YYYY-MM-DD'
    sec = sec.replace('@@DATE@@', DATE)
# '<!--' is banned in a section from here on: the only HTML comments a kit may carry are the two markers above.
assert '@@' not in sec and '<!--' not in sec, 'the section still has a placeholder (or an HTML comment, which sections may not carry)'
# Items that may not make the release. DROP="t-AAAA t-BBBB" removes each bullet that cites one of those cards
# (a bullet = a '- ' line plus its indented continuation lines), in BOTH languages.
drop = set(os.environ.get('DROP', '').split())
def drop_bullets(text, cards):
    blocks, cur = [], []
    for line in text.split('\n'):
        if line.startswith('  ') and cur and cur[0].startswith('- '):
            cur.append(line)
        else:
            if cur: blocks.append(cur)
            cur = [line]
    if cur: blocks.append(cur)
    cites = lambda b: any(re.search(r'[(,] ?%s\b' % re.escape(c), ' '.join(b)) for c in cards)
    return '\n'.join(l for b in blocks if not (b[0].startswith('- ') and cites(b)) for l in b)
if drop:
    sec = drop_bullets(sec, drop)
    print('cut: dropped bullets for %s' % ' '.join(sorted(drop)))
# ...and every card the section still cites must really be in this tree (a merge or commit names it), so a bullet
# for work that did not land cannot ship. TODO markers are refused outright.
# "Names it" = the card id is in the SUBJECT of a commit that changes something outside the cut kit itself (a kit
# commit that merely lists the cards, like the one adding this file, does not count; that loophole was measured).
import subprocess
git = lambda *a: subprocess.run(['git'] + list(a), capture_output=True, text=True, check=True).stdout
KIT = ('tools/cut', 'tools/shelf.sh')   # every tools/cut*/ kit (cut/, cut675/, cut676/...) and the shelf
# The NEWEST such commit decides (Kelly, F1): `git revert -m1 <merge>` is the documented way to drop a card, and the
# revert's subject names the card too. So count the leading `Revert "` prefixes of that newest subject: odd = the card
# was reverted (not landed), even = landed (a revert of a revert brings it back).
def landed(card):
    for line in git('log', '--format=%H %s', 'HEAD').splitlines():
        h, _, subj = line.partition(' ')
        if not re.search(r'\b%s\b' % re.escape(card), subj): continue
        files = [f for f in git('show', '--first-parent', '--name-only', '--format=', h).splitlines() if f]
        if not any(not f.startswith(KIT) for f in files): continue
        reverts = len(re.match(r'^(?:Revert ")*', subj).group(0)) // len('Revert "')
        return reverts % 2 == 0
    return False
cited = sorted(set(re.findall(r'\(t-(\d{4})', sec)) | set(re.findall(r', t-(\d{4})\)', sec)))
missing = [c for c in cited if not landed('t-' + c)]
assert not missing, 'the CHANGELOG cites cards not in HEAD: %s (merge them or DROP them)' % ', '.join('t-' + c for c in missing)
print('cut: cards cited and present in HEAD: %s' % ', '.join('t-' + c for c in cited))
for f in (SECTION, NOTES, 'docs/UPDATING.md'):
    assert 'TODO' not in io.open(f, encoding='utf-8').read(), '%s still has a TODO marker' % f
# every assert that can fail runs BEFORE the first write
d = json.load(io.open('package.json', encoding='utf-8')); assert d['version'] == OLD
lock = io.open('package-lock.json', encoding='utf-8').read(); assert json.loads(lock)['version'] == OLD
sites = [('RELEASE.md', 'MSPC-%s-' % OLD, 3), ('docs/index.html', "var REL = '%s'" % OLD, 1), ('docs/llms.txt', 'Current version: %s' % OLD, 1)]
texts = {}
for rel, find, n in sites:
    t = io.open(rel, encoding='utf-8').read()
    assert t.count(find) == n, '%s: expected %d of %r, got %d' % (rel, n, find, t.count(find))
    texts[rel] = t
rd = 'src/shared/releaseDrop.ts'; rds = io.open(rd, encoding='utf-8').read()
old_dv = "export const DROP_VERSION = '%s';" % OLD
assert rds.count(old_dv) == 1, '%s: DROP_VERSION is not %s' % (rd, OLD)
t590 = 'test/t590-release-drop-i18n.test.cjs'; ts = io.open(t590, encoding='utf-8').read()
assert ts.count("'%s'" % OLD) == 1, '%s: expected exactly one %r in the SAME set' % (t590, OLD)
pat = re.compile(r'\(cover number %s, (t-\d+) —\n(\s*// it was )' % re.escape(OLD))
assert pat.search(ts), '%s: provenance chain not in the expected shape' % t590
up = io.open('docs/UPDATING.md', encoding='utf-8').read()
assert ('a %s ' % NEW) in up.split('\n')[0], 'docs/UPDATING.md still titled for another version (9th site)'
assert ('sube el número a %s' % OLD) not in up and ('bumps the number to %s' % OLD) not in up
assert '<hash>' not in up
# writes
# newline='' on every write below: Python's text-mode write translates \n to
# os.linesep on its own, which is \r\n on Windows -- without it every file this
# script touches picks up CRLF, breaking readers that compare raw text (t-2154).
d['version'] = NEW
io.open('package.json', 'w', encoding='utf-8', newline='').write(json.dumps(d, indent=2, ensure_ascii=False) + '\n')
lock = lock.replace('"version": "%s"' % OLD, '"version": "%s"' % NEW, 2)
j = json.loads(lock); assert j['version'] == NEW and j['packages']['']['version'] == NEW
io.open('package-lock.json', 'w', encoding='utf-8', newline='').write(lock)
for rel, find, n in sites:
    io.open(rel, 'w', encoding='utf-8', newline='').write(texts[rel].replace(find, find.replace(OLD, NEW)))
io.open(rd, 'w', encoding='utf-8', newline='').write(rds.replace(old_dv, "export const DROP_VERSION = '%s';" % NEW, 1))
CARD = os.environ['CARD']
ts = ts.replace("'%s'" % OLD, "'%s'" % NEW, 1)
ts = pat.sub(lambda m: '(cover number %s, %s —\n%s%s for %s, ' % (NEW, CARD, m.group(2), OLD, m.group(1)), ts, count=1)
io.open(t590, 'w', encoding='utf-8', newline='').write(ts)
io.open('CHANGELOG.md', 'w', encoding='utf-8', newline='').write(cl[:ui] + '\n' + sec.rstrip('\n') + '\n' + cl[uj:])
io.open('build/release-notes.md', 'w', encoding='utf-8', newline='').write(io.open(NOTES, encoding='utf-8').read())
print('cut: all sites written (%s -> %s)' % (OLD, NEW))
PY
node tools/check-release-links.cjs
echo "cut: after the build, shelve with: tools/shelf.sh $NEW dist (+ mac zip if built; it stays UNLISTED in the docs)   (newest LOOSE in hive/build/, previous -> hive/build/viejos/, MSPC-$NEW-SHA256SUMS; NO per-version subfolders)"
test -n "${SKIP_TESTS:-}" && { echo "cut: SKIP_TESTS set (rehearsal), gate tests not run"; exit 0; }
node --test --test-concurrency=1 test/t863-release-version-sites.test.cjs test/t636-release-gates.test.cjs test/t590-release-drop-i18n.test.cjs test/release-notes.test.cjs test/locale-parity.test.cjs test/t742-changelog-in-asar.test.cjs test/t744-installed-matches-lock.test.cjs test/t934*.test.cjs
