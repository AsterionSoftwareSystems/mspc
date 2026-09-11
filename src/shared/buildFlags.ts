/**
 * BUILD DECISIONS THAT THE UI HAS TO BE ABLE TO SEE.
 *
 * These two used to be private `const`s inside updater.ts and analytics.ts. That
 * was enough to make the build refuse updates and telemetry — and not enough for
 * Settings to know it had been refused: two toggles rendered ON for features the
 * build had switched off, and flipping them changed nothing (t-448 forensics,
 * t-450; Nicolás's screenshot showed both "on"). The renderer already imports
 * shared code at build time, so the smallest honest channel is to move the
 * decision here and let main AND the renderer read the same value. No IPC, no
 * preload, and — the point — ONE source of truth: a second copy of either flag
 * in the renderer would be the drift that t-415 removed from the resume field.
 *
 * They are literal `true`s on purpose. A literal lets the bundler fold
 * `if (UPDATES_DISABLED)` and drop the code behind it, which is what keeps the
 * electron-updater and posthog-node code paths out of the compiled main. If a
 * future bundler stops folding an imported literal, the fix is a build-time
 * `define` (electron.vite.config.ts already carries some), never a runtime flag.
 *
 * Restoring either feature means flipping it HERE, together with the rest of
 * that feature's kill switches — for updates, electron-builder's `publish:` and
 * the `autoUpdate` default in main/config.ts.
 */

/** The fork's build refuses auto-updates (updater.ts layers 1–4). */
export const UPDATES_DISABLED = true;

/** The fork's build sends no product analytics (analytics.ts). */
export const ANALYTICS_DISABLED = true;
