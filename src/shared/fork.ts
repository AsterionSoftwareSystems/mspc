/**
 * FORK IDENTITY — where the name lives.
 *
 * The name is PROVISIONAL and Nicolás decides it, INCLUDING when it changes.
 * "Michael Scott Paper Company" is the company that forks off Dunder Mifflin,
 * which is exactly this repo's relationship to Munder Difflin.
 *
 * READ THIS BEFORE TRUSTING A "ONE PLACE" CLAIM. This file is the one place the
 * name lives for CODE: every surface that shows it imports from here — credits,
 * the welcome title and body, focus mode, the IDE bar, the BrowserWindow title
 * (`grep -rn FORK_NAME`; test/fork-name-surfaces pins them).
 * It is NOT the one place for PROSE: README.md, NOTICE.md and the <title> in
 * src/renderer/index.html carry the name as literal text, because markdown and
 * static HTML cannot import a TypeScript constant (the <title> is pinned equal
 * to FORK_NAME by that same test). An earlier version of this comment promised
 * the README "reads this", which was never possible — a promise a .md file
 * cannot keep, and the second source of truth this file claims to prevent.
 * Renaming means this file PLUS those three. Three places stated beats one
 * place promised.
 *
 * Upstream's own product strings (package.json `name`, electron-builder
 * `productName`/`appId`, app.setName) are deliberately UNTOUCHED — the window
 * title was renamed in t-467, on Nicolás's say-so; those stay —
 * renaming those is a separate, deliberate step that would churn every future
 * diff against upstream. NOTE, because it is an argument that did not exist
 * when that call was made: the app's config directory comes from
 * `app.getPath('userData')`, which follows `productName`, so renaming it would
 * also isolate this fork's config from the running app's. That is a decision
 * for its own card, not a side effect to slip in here.
 */
export const FORK_NAME = 'Michael Scott Paper Company';

/**
 * VERSIONING — read this before "fixing" the number.
 *
 * The fork stays on the 0.4.6 line FOREVER and only the last number goes up:
 * 0.4.646, 0.4.647, 0.4.648… Every bump is an update. Nicolás decided this.
 *
 * Why 646 and not something tidier:
 *   - it keeps the literal string "0.4.6" inside the number, so the base this
 *     fork came from is legible in the version itself;
 *   - it does not collide with any 0.4.7 / 0.4.7-rc tag upstream may cut.
 *
 * Why not the shapes that look nicer. `0.4.6.1` is NOT valid semver — four
 * parts; `semver.valid()` returns null, and npm lets you write it anyway, which
 * is exactly how it slips in unnoticed. `0.4.6+1` IS valid, but the standard
 * IGNORES build metadata when comparing, so +2 is not greater than +1 and every
 * bump would compare equal. A large patch number is valid and compares
 * NUMERICALLY, not alphabetically (measured with this repo's own semver:
 * 0.4.646 > 0.4.6, 0.4.647 > 0.4.646, 0.4.646 < 0.5.2).
 *
 * Where it sits relative to upstream, measured rather than assumed: 0.4.646 is
 * ABOVE upstream's whole 0.4.x patch line (> 0.4.7, > 0.4.99) and BELOW 0.5.0.
 * So we never tie with an upstream tag, in either direction.
 *
 * THE NUMBER ITSELF LIVES IN package.json — one source of truth, which is what
 * `app.getVersion()`, electron-builder's `${version}` artifact names and the
 * runtime info handed to agents all read. JSON cannot carry a comment, which is
 * why the rule is written here, next to `UPSTREAM.tag` — the value it is most
 * likely to be confused with. `UPSTREAM.tag` is where we FORKED FROM and does
 * not move; the package version is OURS and does.
 */

/** Upstream, and the licence we inherit. Kept alongside the name so an attribution
 *  surface cannot drift from the fork's identity. */
export const UPSTREAM = {
  name: 'Munder Difflin',
  author: 'Chaitanya Giri',
  repo: 'https://github.com/chaitanyagiri/munder-difflin',
  tag: 'v0.4.6',
  commit: '64bd64d',
  licence: 'MIT'
} as const;

/**
 * INVARIANT I1 — the LimeZu credit is not ours to remove.
 *
 * The pixel art is licensed from LimeZu under the Complete Version licence, which
 * requires a LIVE credit. It stays in the README and on the in-app credits screen
 * whether or not we ever publish, and it does NOT come off when the app is
 * renamed — a rename is exactly when a credit like this gets lost.
 */
export const ART_CREDIT = {
  author: 'LimeZu',
  work: 'Modern Interiors — RPG Tileset [16x16]',
  url: 'https://limezu.itch.io/moderninteriors'
} as const;
