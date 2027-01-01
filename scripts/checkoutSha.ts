import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * t-603 R3: the short sha of the checkout that IS `dir` — or a throw, which the caller
 * (resolveBuildInfo, src/shared/buildInfo.ts) already treats as "no git here".
 *
 * `git rev-parse` run in a directory with no .git of its own WALKS UP and answers for the first repo it
 * finds. A release build is made from a `git archive | tar` export (hive/release/go600.sh) — no .git —
 * that sits inside another checkout, so a bare `git rev-parse --short HEAD` there stamps the build with a
 * sha that belongs to a DIFFERENT repo and does not exist in this app. So before trusting the sha, git must
 * say `dir` itself is the top level of the repo it is talking about.
 */
export function checkoutShortSha(dir: string): string {
  const git = (args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const top = git(['rev-parse', '--show-toplevel']);
  // realpath both sides: /tmp vs /private/tmp, a symlinked checkout, and git's forward slashes on
  // Windows. realpathSync.native (not the plain, pure-JS realpathSync) is needed there specifically
  // (t-2154): it calls the real Win32 API, which resolves an 8.3 short name (os.tmpdir() can return
  // one, e.g. RUNNER~1) to its long form the same way git's own answer already is.
  if (realpathSync.native(resolve(top)) !== realpathSync.native(resolve(dir))) {
    throw new Error(`git answers for ${top}, not for ${dir}`);
  }
  return git(['rev-parse', '--short=7', 'HEAD']);
}
