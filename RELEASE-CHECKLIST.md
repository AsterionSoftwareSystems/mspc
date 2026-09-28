# Release checklist: verifying the updater

The auto-updater ships across a version hop, so **the code in a release is only
exercised by the NEXT release**. A build's own updater is proven by whether the
build after it lands, not by the build itself. This checklist is how a release
runner confirms it, because the paths that matter most are the ones a clean,
successful release never touches.

> **Where this fork stands today (t-659).** Auto-update is off on purpose — `publish: null` in
> `electron-builder.yml`, which is layer 3 of that invariant, and `UPDATES_DISABLED` in the app — and
> there is no macOS build. So most of what follows does not run today: it is the procedure for the day
> updates are restored on the FORK's own feed, which `electron-builder.yml`'s comment describes as a
> deliberate decision to be taken on purpose. A 0.4.x release today is built locally and verified from
> its `.sha256` sidecars — see [`RELEASE.md`](RELEASE.md) and [`docs/UPDATING.md`](docs/UPDATING.md).
> The section that DOES apply now is **Before the tag**, immediately below.

## Before the tag: mechanical gates (run these first)

- [ ] **`npm run check:links` passes.** Every download link in `RELEASE.md` and every advertised
  version in `docs/index.html` / `docs/llms.txt` must match `package.json`. electron-builder bakes
  the version into each artifact name, so a version left behind here turns the release page's
  download buttons into 404s the moment the tag ships. This is also enforced in CI on `main` and
  `release/**`, but run it locally before you tag. After the build,
  `npm run check:links -- --artifacts dist` (or the directory the release was copied into) additionally
  requires every artifact `RELEASE.md` advertises to EXIST there, each with a `.sha256` sidecar whose
  digest is the file's — the same check `RELEASE.md` tells a user to run.
- [ ] **`package.json` version is the real release version** (not an `-rc` string), and `RELEASE.md`
  and `CHANGELOG.md` name that same version. `build/release-notes.md` carries **no** version — it is
  the toast body and the app renders the number around it; no cut since 0.4.652 has put one there, so
  do not add one.
- [ ] **`package-lock.json` is bumped too — BOTH fields.** Its root `"version"` and
  `packages[""]."version"` must equal `package.json`'s. A cut edits `package.json` by hand, so the
  lock does not follow on its own: `npm install --package-lock-only`, or edit the two lines. This was
  missed in 0.4.657 and **nothing caught it** — not the suite, not `npm run check:links` (it does not
  read the lock), not CI, and not this checklist, which never asked for it. `t863-release-version-sites`
  now pins it, but the pin exists because the step was invisible here first.
- [ ] **`src/shared/releaseDrop.ts` `DROP_VERSION` is bumped too, and the t-590 `SAME` entry with
  it.** It is the release deck's cover number, so a stale one ships a deck that contradicts the app.
  `check:links` does not look at it and `t863-release-version-sites` does not either — only
  `t636-release-gates` case (a) does. The `SAME` set in `test/t590-release-drop-i18n.test.cjs` tracks
  it because the cover number is identical in both languages, and its provenance comment is
  **extended**, never overwritten (precedent: `9df8ce117`). This was missed in the 0.4.658 cut, whose
  own recipe ran only one of the three version gates and therefore reported 54/54 while red.
- [ ] **`docs/UPDATING.md` is rewritten for the new version.** It is the document `CHANGELOG.md`
  sends the user to, so a stale one hands them instructions for the previous release. **No test
  catches this** — it is prose. Three things go wrong quietly: the version throughout; the artifact
  list (which platforms this batch actually built); and the **file names**, which come from
  `electron-builder.yml` `artifactName` and carry **no commit hash** — Windows is
  `MSPC-<version>-win-x64-{setup,portable}.exe`, Linux is
  `MSPC-<version>-linux-x86_64.AppImage`. Read them from the config, never from the previous release's
  text. Scenario B/B2 are version-relative and shift by one; the warnings about specific broken
  versions (0.4.655's pre-addendum packages) are HISTORY and must not shift.
- [ ] **All three local binaries are published to `/home/neindev8/HarnessAgents/hive/build/`.** After
  both `npm run dist:linux` and `npm run dist:win` finish, run `npm run dist:publish`. The publisher
  requires the AppImage, Windows setup, and Windows portable artifacts for the exact `package.json`
  version; creates only missing per-artifact `.sha256` sidecars; verifies the source and staged copies
  with `sha256sum -c`; and refuses to overwrite an existing release. The destination can be redirected
  only for an isolated rehearsal with `MSPC_RELEASE_OUT`. Then run
  `npm run check:links -- --artifacts /home/neindev8/HarnessAgents/hive/build`. This post-dist copy
  neither changes nor authorizes the cut/land decision.

## The proving hop (rehearse on prereleases, before the real release)

`0.4.6` is delivered by `0.4.5`'s updater, so `0.4.6` arriving proves the OLD
code worked. Only a hop that STARTS on our new code proves it. So rehearse on
prereleases first: publish `0.4.6-rc.1`, then a no-op `0.4.7-rc.1`, and drive
the hop `0.4.6-rc.1` -> `0.4.7-rc.1` on a test machine BEFORE the real `0.4.6`
exists. Same evidence, earlier, with any failure landing on a throwaway.

Why it is safe: a `-rc.1` tag publishes as a GitHub pre-release (release.yml,
`prerelease: contains(ref_name, '-')`), and electron-updater only offers a
pre-release to a client whose OWN version is a pre-release (allowPrerelease
defaults to that, verified in 6.8.9). So a stable `0.4.5` client sees neither
rc, on the native path or the notify-only fallback. Only a machine already on
`0.4.6-rc.1` sees `0.4.7-rc.1`.

Two things to hold: a tester must MANUALLY install `0.4.6-rc.1` first (a `0.4.5`
machine sees nothing, which is the point); and a machine left on `0.4.7-rc.1`
stays AHEAD of the real `0.4.6` (`0.4.7-rc.1 > 0.4.6` and we do not allow
downgrade), so reset rehearsal machines by reinstalling manually afterward. A
`0.4.6-rc.1` machine that does nothing self-heals to the real `0.4.6` when it
ships, because a release outranks its own pre-release.

If the rehearsal passes, the real `0.4.6` is that SAME tree with only
`package.json`'s version bumped from `0.4.6-rc.1` to `0.4.6` (the build reads
the version from package.json, not the tag), nothing else. Any CODE change
between the rehearsal and the release means re-rehearse.

**Release gate (hard): each rc (and the real release) must be a COMPLETE signed,
notarized, stapled run of the real pipeline, not a `git tag` and not a version bump.** A release
missing that silently falls back to manual and proves nothing. macOS is CONFIGURED but not cut.
`electron-builder.yml` already declares the `dmg` and `zip` targets, the icon, the entitlements and the
hardened runtime, and `build/notarize.cjs` skips notarization and leaves the build unsigned when no
`APPLE_*` credentials are in the environment. What is missing is an artifact: no release has produced
one. An **Intel, unsigned** dmg is approved in principle and not scheduled. So this half of the gate is
**DORMANT UNTIL AN INTEL DMG IS CUT** — not satisfied, not unreachable, and not something a release can
quietly claim. When one is cut, two things follow: Squirrel.Mac additionally needs the universal zip,
its `.blockmap` and the channel file electron-builder writes for that platform, with that file's
`path:` pointing at the zip and not at the dmg; and the declared arch is `universal`, so an Intel-only
dmg is an explicit `x64` build rather than the default.

## What a clean 0.4.7 proves on its own (the happy path)

Install `0.4.6-rc.1`, publish a complete `0.4.7-rc.1`, then watch that client:

- [ ] the badge moves check -> available -> downloading -> downloaded on its own
- [ ] at `downloaded` the badge's primary action is **restart**, not a manual download
- [ ] clicking it quits, installs `0.4.7-rc.1`, and relaunches into the new version
- [ ] after relaunch the badge shows the "just updated" state

## What a clean release CANNOT reach (inject these by hand)

These only run when a user is already in trouble, so a healthy release never
exercises them. A skipped check here means they ship unwitnessed.

- [ ] **Timeout, fallback, and the error-state link (guards `updater.ts` + #325).**
  Cut the network, then trigger a check. Within ~30s the badge must reach an
  **error** state, never a permanent `checking` spinner, and offer a working
  download link (releases page). Restore the network; the next check recovers.
- [ ] **Restart re-entry (#324).** With an update staged at `downloaded`, click
  restart twice in quick succession. It must NOT wedge with "The command is
  disabled and cannot be executed"; a refused or failed quit reports back and
  the button recovers rather than spinning.
- [ ] **Success is visible (#326).** On the latest version, click the badge. It
  must show a positive "you are on the latest version" acknowledgement, not
  settle silently to a grey chip. (This one needs no real update: verify it on
  any build.)

## Tested vs rc-only (keep this split in every report)

- **Verified without a release** (unit tests, typecheck, and dev `update:simulate`):
  badge state-rendering and click-wiring for every state, and the no-update
  acknowledgement.
- **Only a real signed release can exercise**: `downloadUpdate`, `quitAndInstall`,
  and the Squirrel install itself. Do not let this half borrow the tested half's
  confidence: report which is which.
