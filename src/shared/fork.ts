/**
 * FORK IDENTITY — the one place the name lives.
 *
 * The name is PROVISIONAL and Nicolás decides it. Change `FORK_NAME` here and
 * nothing else needs finding: the README header, the in-app credits screen and
 * the report all read this. Upstream's own product strings (package.json
 * `name`, electron-builder `productName`/`appId`, the window title) are
 * deliberately UNTOUCHED — renaming those is a separate, deliberate step, and
 * doing it now would churn every future diff against upstream for no gain.
 *
 * "Michael Scott Paper Company" is the company that forks off Dunder Mifflin,
 * which is exactly this repo's relationship to Munder Difflin.
 */
export const FORK_NAME = 'Michael Scott Paper Company';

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
