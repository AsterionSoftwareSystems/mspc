import type { TFunction } from 'i18next';

/**
 * t-737: the git error channel reaches the screen in the user's language.
 *
 * WHY THIS EXISTS. `src/main/git.ts` answers failures as `{ error: string }` —
 * one free-form prose channel carrying two populations that read alike and are
 * not alike at all:
 *
 *   (A) messages the APP composes. We own every word: 'invalid revision',
 *       'path escapes repository root', `working tree has N uncommitted
 *       change(s) — commit or stash first`, and the rest of the table below.
 *   (B) git's own stderr, forwarded verbatim.
 *
 * t-736 pinned git to `LC_ALL=C` so main can parse git without a translation
 * changing the words underneath it. That fixed the parsing and made the screen
 * uniformly English — it did not break Spanish, because (A) was ALREADY
 * hardcoded English and only (B) had ever been translated, by accident, by
 * git itself. This module translates (A) properly, and is honest about (B).
 *
 * (A) IS TRANSLATED. Each shape maps to a code, each code to a locale key.
 * (B) IS NOT, AND MUST NOT BE. git's stderr is not our text: matching its prose
 * to translate it would rebuild, in the renderer, exactly the dependency on
 * git's wording that t-736 removed from main — and it would break on any git
 * version that rephrases a message. So unrecognised text is FRAMED instead:
 * a translated sentence that says git refused, plus git's own words verbatim.
 * The user reads a Spanish sentence; the detail stays quotable in a bug report.
 *
 * THE BRITTLE PART, NAMED. Population (A) is matched on prose we happen to own,
 * so an edit to a literal in `git.ts` would silently drop that translation back
 * to the generic frame — a silent fallback, the worst kind of failure, because
 * the screen still looks fine. That is not answered with care: it is answered by
 * `test/t737-git-error-i18n.test.cjs`, which reads the literals straight out of
 * `git.ts` and fails when one of them stops classifying. Drift turns the suite
 * red instead of turning the UI English.
 */
export type GitErrorCode =
  | 'invalidRevision'
  | 'pathEscapes'
  | 'fileTooLarge'
  | 'fileTooLargeMb'
  | 'cleanTreeUnverifiable'
  | 'dirtyTree'
  | 'heldByWorktree'
  | 'gitExited'
  | 'gitMissing'
  | 'repoGone'
  | 'empty'
  | 'fromGit';

export interface GitErrorClass {
  code: GitErrorCode;
  /** Values lifted out of the message, passed straight to the locale string. */
  params: Record<string, string | number>;
  /** For `cleanTreeUnverifiable`: the inner error, itself classifiable. */
  inner?: string;
}

/**
 * Anchored on purpose. An unanchored match would let git's own stderr — which
 * can quote a branch name, a path, or a whole diff — collide with one of our
 * shapes and be mistranslated into a message about something else. A wrong
 * translation is worse than an untranslated one: the untranslated case is
 * visibly English, the mistranslated case is confidently wrong.
 */
export function classifyGitError(raw: unknown): GitErrorClass {
  if (typeof raw !== 'string' || raw.trim() === '') return { code: 'empty', params: {} };
  const s = raw.trim();

  if (s === 'the repository folder no longer exists') return { code: 'repoGone', params: {} };
  if (s === 'git is not installed, or not on PATH') return { code: 'gitMissing', params: {} };
  if (s === 'invalid revision') return { code: 'invalidRevision', params: {} };
  if (s === 'path escapes repository root') return { code: 'pathEscapes', params: {} };
  if (s === 'file too large to diff (>2 MB)') return { code: 'fileTooLarge', params: {} };

  const mb = /^file too large to diff \((\d+(?:\.\d+)?) MB\)$/.exec(s);
  if (mb) return { code: 'fileTooLargeMb', params: { mb: mb[1] } };

  const dirty = /^working tree has (\d+) uncommitted changes? — commit or stash first$/.exec(s);
  if (dirty) return { code: 'dirtyTree', params: { count: Number(dirty[1]) } };

  const held = /^'(.+)' is checked out in another worktree: (.+)$/.exec(s);
  if (held) return { code: 'heldByWorktree', params: { ref: held[1], path: held[2] } };

  const exited = /^git exited (\d+)$/.exec(s);
  if (exited) return { code: 'gitExited', params: { code: Number(exited[1]) } };

  // Prefix, not equality: the tail is another error, translated in its own right.
  const unverifiable = /^could not verify a clean tree: ([\s\S]+)$/.exec(s);
  if (unverifiable) return { code: 'cleanTreeUnverifiable', params: {}, inner: unverifiable[1] };

  return { code: 'fromGit', params: { detail: s } };
}

/**
 * The single door the renderer uses. Every site that used to render a raw
 * `res.error` calls this instead, so there is one place where a git failure
 * becomes a sentence a person can read.
 */
export function translateGitError(raw: unknown, t: TFunction): string {
  const c = classifyGitError(raw);
  if (c.code === 'cleanTreeUnverifiable') {
    return t('gitError.cleanTreeUnverifiable', { detail: translateGitError(c.inner, t) });
  }
  return t(`gitError.${c.code}`, c.params);
}
